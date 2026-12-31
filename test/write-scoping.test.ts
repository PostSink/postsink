// The dashboard checks in ../worker/routes/admin.ts that an inbox or message addressed by id is the account's own. Each
// write also carries an owner clause of its own, so a route added without that check, or a mistake in it, still can't change
// another account's data. Here the route check is switched off and Bob tries every write with Alice's ids.

import type { Context } from "hono";
import { getCookie, deleteCookie } from "hono/cookie";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/env";
import type { Extension } from "../worker/extension";
import { sqliteD1 } from "./helpers/d1";
import { OPERATOR, client, internet, twoAccounts, type Someone } from "./helpers/accounts";

const guards = vi.hoisted(() => ({ off: false }));

// With `guards.off`, the lookups the route check uses find any inbox and message, whoever's it is.
vi.mock("../worker/inboxes", async (load) => {
  const real = await load<typeof import("../worker/inboxes")>();
  return {
    ...real,
    getInboxById: async (env: Env, id: string) => {
      if (!guards.off) return real.getInboxById(env, id);
      const r = await env.DB.prepare("SELECT * FROM mappings WHERE id = ?").bind(id).first<import("../worker/inboxes").InboxRow>();
      return r ? real.rowToInbox(r) : null;
    },
  };
});
vi.mock("../worker/routes/admin/shared", async (load) => {
  const real = await load<typeof import("../worker/routes/admin/shared")>();
  return { ...real, ownMessageIds: async (env: Env, ids: string[]) => (guards.off ? ids : real.ownMessageIds(env, ids)) };
});

const { createApp } = await import("../worker/app");
const { migrate } = await import("../worker/schema");

afterEach(() => {
  guards.off = false;
  vi.unstubAllGlobals();
});

async function world() {
  const net = internet();
  const { d1, raw } = sqliteD1();
  await migrate(d1);
  const extension = {
    account: async (c: Context) => { const id = getCookie(c, "who"); return id ? { id, email: `${id}@example.com`, name: id } : null; },
    signOut: (c: Context) => void deleteCookie(c, "who"),
    sessionInfo: () => ({}),
    limits: async () => ({ inboxes: 5, messageBytes: 65536, usage: { name: "t", inboxes_limit: 5, messages_limit: 1000, messages_used: 0, retention_limit_days: 7 } }),
    allowance: async () => true,
    purge: async () => {},
    cloudflare: { available: () => false, state: async () => "none", token: async () => null, disconnect: async () => {} },
    retriesPerRun: 30,
  } as unknown as Extension;
  const env = { DB: d1, EXTENSION: extension, EMAIL: { send: vi.fn() }, CF_API_TOKEN: OPERATOR.token, RESEND_API_KEY: OPERATOR.resend, CF_ACCOUNT_ID: "f".repeat(32) } as unknown as Env;
  const app = createApp(extension);
  const { as, send } = client(app, env);
  const user = (id: string): Someone => ({ id, cookie: `who=${id}`, api: as(`who=${id}`) });
  return { app, raw, net, send, user };
}

const hers = (raw: { prepare(sql: string): { all(...a: never[]): unknown[] } }) => JSON.stringify([
  raw.prepare("SELECT * FROM mappings WHERE user_id = 'alice-id'").all(),
  raw.prepare("SELECT * FROM messages WHERE mapping_id IN (SELECT id FROM mappings WHERE user_id = 'alice-id')").all(),
  raw.prepare("SELECT * FROM destinations WHERE mapping_id IN (SELECT id FROM mappings WHERE user_id = 'alice-id')").all(),
  raw.prepare("SELECT * FROM inbox_rules WHERE inbox_id IN (SELECT id FROM mappings WHERE user_id = 'alice-id')").all(),
  raw.prepare("SELECT * FROM sources WHERE inbox_id IN (SELECT id FROM mappings WHERE user_id = 'alice-id')").all(),
  raw.prepare("SELECT * FROM categories WHERE inbox_id IN (SELECT id FROM mappings WHERE user_id = 'alice-id')").all(),
  raw.prepare("SELECT * FROM message_categories WHERE message_id IN (SELECT id FROM messages WHERE mapping_id IN (SELECT id FROM mappings WHERE user_id = 'alice-id'))").all(),
  raw.prepare("SELECT id, revoked_at FROM api_keys WHERE mapping_id IN (SELECT id FROM mappings WHERE user_id = 'alice-id')").all(),
]);

describe("writes with the route check switched off", () => {
  it("still change nothing of another account's", async () => {
    const w = await world();
    const { bob, inbox, hook, rule, message, keyId, one, source, category } = await twoAccounts(w, w.user("alice-id"), w.user("bob-id"));
    const before = hers(w.raw);
    guards.off = true;
    const tries: [string, string, unknown?][] = [
      ["PATCH", `/messages/${message}`, { read: true, starred: true, archived: true }],
      ["POST", "/messages/bulk", { ids: [message], action: "star" }],
      ["POST", "/messages/bulk", { ids: [message], action: "archive" }],
      ["POST", "/messages/bulk", { ids: [message], action: "delete" }],
      ["DELETE", `/messages/${message}`],
      ["PATCH", `/inboxes/${inbox.id}`, { name: "Taken by Bob", mode: "server" }],
      ["PATCH", `/inboxes/${inbox.id}/destinations/${hook}`, { name: "Bob's now", enabled: false }],
      ["DELETE", `/inboxes/${inbox.id}/destinations/${hook}`],
      ["PATCH", `/inboxes/${inbox.id}/rules/${rule}`, { name: "Bob's rule", enabled: false }],
      ["DELETE", `/inboxes/${inbox.id}/rules/${rule}`],
      ["PUT", `/inboxes/${inbox.id}/signing`, { scheme: "github" }],
      ["DELETE", `/inboxes/${inbox.id}/signing`],
      ["DELETE", `/inboxes/${inbox.id}/keys/${keyId}`],
      ["POST", "/messages/bulk/categories", { ids: [message], add: [category] }],
      ["POST", "/messages/bulk/categories", { ids: [message], remove: [category] }],
      ["PATCH", `/inboxes/${one}/sources/${source}`, { name: "Bob's now", enabled: false }],
      ["DELETE", `/inboxes/${one}/sources/${source}`],
      ["PATCH", `/inboxes/${one}/categories/${category}`, { name: "Bob's now" }],
      ["DELETE", `/inboxes/${one}/categories/${category}`],
      ["DELETE", `/inboxes/${inbox.id}`],
    ];
    for (const [method, path, body] of tries) {
      await bob.api(path, method, body);
      expect(hers(w.raw), `${method} ${path} changed Alice's data`).toBe(before);
    }
  });
});
