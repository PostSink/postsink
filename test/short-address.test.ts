// Short inbox addresses (address.ts): `/inbox/<short>` on the dashboard's host, the long `/v1/in/<uuid>` still working beside it.

import { getCookie, deleteCookie } from "hono/cookie";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createWorker, inboxPath, ingestPath } from "../worker/app";
import { MIGRATIONS, migrate } from "../worker/schema";
import { SHORT_ADDRESS, isShortAddress, newShortAddress } from "../worker/address";
import { placeAccount } from "../worker/shards";
import { advanceMoves, requestMove } from "../worker/shard-move";
import type { Env } from "../worker/env";
import type { Extension } from "../worker/extension";
import { sqliteD1 } from "./helpers/d1";
import { fakeR2 } from "./helpers/r2";
import { client, internet, type Someone } from "./helpers/accounts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const standIn = (): Extension => ({
  account: async (c) => {
    const id = getCookie(c, "who");
    return id ? { id, email: `${id}@example.com`, name: id } : null;
  },
  signOut: (c) => void deleteCookie(c, "who"),
  limits: async () => ({ inboxes: 10, messageBytes: 512 * 1024, usage: { name: "test", inboxes_limit: 10, messages_limit: 1000, messages_used: 0, retention_limit_days: 30 } }),
  allowance: async () => true,
  purge: async () => {},
  bucket: { from: 16 * 1024, key: (u, i, m) => `tenants/${u}/${i}/${m}` },
  retriesPerRun: 30,
});

const SITE = "https://site.example";
const HOST = "https://app.example.com";

async function world(shards: string[] = []) {
  internet();
  const main = sqliteD1();
  await migrate(main.d1);
  const extra = Object.fromEntries(shards.map((n) => [n, sqliteD1()]));
  const extension = standIn();
  const assets = vi.fn(async () => new Response("<html>dashboard</html>", { headers: { "content-type": "text/html" } }));
  const env = {
    DB: main.d1, EXTENSION: extension, BUCKET: fakeR2().bucket, ASSETS: { fetch: assets }, EMAIL: { send: async () => ({ messageId: "x" }) },
    ...Object.fromEntries(Object.entries(extra).map(([n, d]) => [n, d.d1])),
  } as unknown as Env;
  const { as } = client(createApp(extension), env);
  const user = (id: string): Someone => ({ id, cookie: `who=${id}`, api: as(`who=${id}`) });
  // The whole Worker, as a request reaches it: that is where `/inbox/…` is told apart from the dashboard's pages.
  const worker = createWorker(extension);
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
  const fetch = async (path: string, init: RequestInit = {}) => {
    const r = await worker.fetch(new Request(`${HOST}${path}`, init), env, ctx);
    await Promise.all(pending.splice(0));
    return r;
  };
  const form = (path: string, body: Record<string, string>, origin = SITE) =>
    fetch(path, { method: "POST", headers: { origin, "content-type": "application/json", accept: "application/json", "cf-connecting-ip": "203.0.113.7" }, body: JSON.stringify(body) });
  const raws: Record<string, Raw> = { main: main.raw, ...Object.fromEntries(Object.entries(extra).map(([n, d]) => [n, d.raw])) };
  return { env, user, fetch, form, raw: main.raw, raws, assets };
}

type Raw = ReturnType<typeof sqliteD1>["raw"];
const count = (raw: Raw, sql: string, ...args: unknown[]) => (raw.prepare(sql).get(...(args as never[])) as { n: number }).n;

async function formInbox(who: Someone, extra: Record<string, unknown> = {}) {
  const r = await who.api("/inboxes", "POST", { name: "Contact", mode: "browser", allowed_origins: [SITE], honeypot_field: "website", rate_limit_max: 1000, ...extra });
  expect(r.status, r.text).toBe(201);
  return r.body.inbox as { id: string; slug: string; short: string };
}

describe("a short address", () => {
  it("is 12 letters and digits from an alphabet with no look-alikes, and random", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const a = newShortAddress();
      expect(a).toMatch(SHORT_ADDRESS);
      expect(a).not.toMatch(/[ilou]/);
      seen.add(a);
    }
    expect(seen.size).toBe(2000);
    expect(isShortAddress("f0e1d2c3-0000-4000-8000-000000000001")).toBe(false);
    expect(isShortAddress("K3M9X2QP7HT4")).toBe(false);
  });

  it("maps /inbox/<id> to the ingest path, on the dashboard's host and the ingest host", () => {
    expect(inboxPath("/inbox/k3m9x2qp7ht4")).toBe("/v1/in/k3m9x2qp7ht4");
    expect(inboxPath("/inbox/k3m9x2qp7ht4/")).toBe("/v1/in/k3m9x2qp7ht4");
    expect(inboxPath("/inboxes/k3m9x2qp7ht4")).toBeNull();
    expect(inboxPath("/inbox/a/b")).toBeNull();
    expect(inboxPath("/inbox/")).toBeNull();
    expect(ingestPath("/inbox/k3m9x2qp7ht4")).toBe("/v1/in/k3m9x2qp7ht4");
  });
});

describe("posting to the short address", () => {
  it("every new inbox gets one, and the dashboard is told to show addresses under /inbox", async () => {
    const w = await world();
    const alice = w.user("alice");
    const a = await formInbox(alice);
    const b = await formInbox(alice, { name: "Other" });
    expect(a.short).toMatch(SHORT_ADDRESS);
    expect(b.short).toMatch(SHORT_ADDRESS);
    expect(a.short).not.toBe(b.short);
    expect(a.slug).toMatch(/^[0-9a-f-]{36}$/);
    const instance = await alice.api("/instance");
    expect(instance.body.instance.post_base).toBe(`${HOST}/inbox`);
  });

  it("takes a form's post like the long address does, and the long address keeps working", async () => {
    const w = await world();
    const a = await formInbox(w.user("alice"));
    expect((await w.form(`/inbox/${a.short}`, { message: "short" })).status).toBe(201);
    expect((await w.form(`/inbox/${a.short}/`, { message: "slash" })).status).toBe(201);
    expect((await w.form(`/v1/in/${a.slug}`, { message: "long" })).status).toBe(201);
    expect((await w.form(`/v1/in/${a.short}`, { message: "short on the long path" })).status).toBe(201);
    expect((await w.form(`/v1/send/${a.slug}`, { message: "original" })).status).toBe(200);
    expect((await w.form(`/inbox/${a.slug}`, { message: "long id on the short path" })).status).toBe(201);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM messages WHERE mapping_id = ? AND status = 'received'", a.id)).toBe(6);
    expect(w.assets).not.toHaveBeenCalled();
  });

  it("checks the site, answers the preflight and catches the honeypot the same on both addresses", async () => {
    const w = await world();
    const a = await formInbox(w.user("alice"));
    for (const path of [`/inbox/${a.short}`, `/v1/in/${a.slug}`]) {
      const pre = await w.fetch(path, { method: "OPTIONS", headers: { origin: SITE, "access-control-request-method": "POST" } });
      expect(pre.status, path).toBe(204);
      expect(pre.headers.get("access-control-allow-origin"), path).toBe(SITE);
      const strangerPre = await w.fetch(path, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
      expect(strangerPre.status, path).toBe(403);
      const ok = await w.form(path, { message: "hi" });
      expect(ok.headers.get("access-control-allow-origin"), path).toBe(SITE);
    }
    const stranger = [await w.form(`/inbox/${a.short}`, { message: "x" }, "https://evil.example"), await w.form(`/v1/in/${a.slug}`, { message: "x" }, "https://evil.example")];
    expect(stranger[0].status).toBe(stranger[1].status);
    expect(stranger[0].status).toBeGreaterThanOrEqual(400);
    const before = count(w.raw, "SELECT COUNT(*) AS n FROM messages WHERE mapping_id = ? AND status = 'received'", a.id);
    const trapped = [await w.form(`/inbox/${a.short}`, { message: "spam", website: "x" }), await w.form(`/v1/in/${a.slug}`, { message: "spam", website: "x" })];
    expect(trapped[0].status).toBe(trapped[1].status);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM messages WHERE mapping_id = ? AND status = 'received'", a.id)).toBe(before);
  });

  it("says to POST when opened, 404s for an unknown address, and leaves the dashboard's pages alone", async () => {
    const w = await world();
    const a = await formInbox(w.user("alice"));
    const opened = await w.fetch(`/inbox/${a.short}`);
    expect(opened.status).toBe(405);
    expect(opened.headers.get("content-type")).toContain("application/json");
    expect((await w.form(`/inbox/${newShortAddress()}`, { message: "x" })).status).toBe(404);
    expect((await w.fetch("/inboxes/new")).status).toBe(200);
    expect(w.assets).toHaveBeenCalledTimes(1);
  });

  it("stops working when the inbox is deleted, both addresses", async () => {
    const w = await world();
    const alice = w.user("alice");
    const a = await formInbox(alice);
    expect((await alice.api(`/inboxes/${a.id}`, "DELETE")).status).toBe(200);
    expect((await w.form(`/inbox/${a.short}`, { message: "x" })).status).toBe(404);
    expect((await w.form(`/v1/in/${a.slug}`, { message: "x" })).status).toBe(404);
  });
});

describe("with shards", () => {
  it("routes a short address to the account's shard, puts it in the map, and forgets it on delete", async () => {
    const w = await world(["SHARD_B"]);
    w.raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('shard_open', 'SHARD_B', 0)").run();
    expect(await placeAccount(w.env, "bob")).toBe("SHARD_B");
    const bob = w.user("bob");
    const b = await formInbox(bob);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM shard_inboxes WHERE slug = ? AND account_id = 'bob'", b.short)).toBe(1);
    expect((await w.form(`/inbox/${b.short}`, { message: "to bob" })).status).toBe(201);
    expect(count(w.raws.SHARD_B, "SELECT COUNT(*) AS n FROM messages WHERE mapping_id = ?", b.id)).toBe(1);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM messages")).toBe(0);
    expect((await bob.api(`/inboxes/${b.id}`, "DELETE")).status).toBe(200);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM shard_inboxes WHERE slug = ?", b.short)).toBe(0);
  });

  it("keeps a short address working after the account moves to another shard", async () => {
    const w = await world(["SHARD_B"]);
    const clock = { now: Date.now() };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const alice = w.user("alice");
    const a = await formInbox(alice);
    // As if made before there were shards: on main, and not in the map.
    w.raw.prepare("DELETE FROM shard_inboxes").run();
    expect((await w.form(`/inbox/${a.short}`, { message: "before" })).status).toBe(201);
    await requestMove(w.env, "alice", "SHARD_B");
    for (let step = 0; ; step++) {
      if (!w.raw.prepare("SELECT phase FROM shard_accounts WHERE phase <> 'home'").get()) break;
      if (step > 500) throw new Error("The move never finished");
      await advanceMoves(w.env, 50);
      clock.now += 10_000;
    }
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM shard_inboxes WHERE slug IN (?, ?) AND account_id = 'alice'", a.short, a.slug)).toBe(2);
    expect(count(w.raws.SHARD_B, "SELECT COUNT(*) AS n FROM mappings WHERE short = ?", a.short)).toBe(1);
    clock.now += 10 * 60_000; // past what any isolate keeps about where an address was
    expect((await w.form(`/inbox/${a.short}`, { message: "after" })).status).toBe(201);
    expect(count(w.raws.SHARD_B, "SELECT COUNT(*) AS n FROM messages WHERE mapping_id = ?", a.id)).toBe(2);
  });
});

describe("inboxes made before short addresses", () => {
  const OLD = MIGRATIONS.filter((m) => m.version <= 23);
  const insert = (raw: Raw, id: string, user = "") =>
    raw.prepare(
      `INSERT INTO mappings (id, slug, name, mode, sender_email, sender_domain, receiver_email, allowed_origins, verified_at, created_at, updated_at, user_id)
       VALUES (?, ?, 'Old', 'browser', '', '', '', '["${SITE}"]', 0, 1, 1, ?)`,
    ).run(id as never, crypto.randomUUID() as never, user as never);

  it("each get a different short address, once, and keep their long one", async () => {
    const db = sqliteD1();
    await migrate(db.d1, OLD);
    for (let i = 0; i < 120; i++) insert(db.raw, `m${i}`);
    const slugs = db.raw.prepare("SELECT id, slug FROM mappings ORDER BY id").all();
    await migrate(db.d1);
    const rows = db.raw.prepare("SELECT id, slug, short FROM mappings ORDER BY id").all() as { id: string; slug: string; short: string }[];
    expect(rows.map(({ id, slug }) => ({ id, slug }))).toEqual(slugs);
    for (const r of rows) expect(r.short).toMatch(SHORT_ADDRESS);
    expect(new Set(rows.map((r) => r.short)).size).toBe(rows.length);
    // Running the step again (an interrupted deploy) changes nothing.
    await MIGRATIONS.find((m) => m.version === 24)!.run(db.d1);
    expect(db.raw.prepare("SELECT id, slug, short FROM mappings ORDER BY id").all()).toEqual(rows);
  });

  it("on a shard, are put in the main database's map, so a post finds them", async () => {
    const main = sqliteD1();
    await migrate(main.d1);
    const shard = sqliteD1();
    await migrate(shard.d1, OLD);
    insert(shard.raw, "m1", "carol");
    insert(shard.raw, "m2", "carol");
    insert(shard.raw, "m3"); // no account: never in the map
    await migrate(shard.d1, MIGRATIONS, "schema_version", { DB: shard.d1, MAIN_DB: main.d1 } as unknown as Env);
    const shorts = (shard.raw.prepare("SELECT short FROM mappings WHERE user_id = 'carol' ORDER BY id").all() as { short: string }[]).map((r) => r.short);
    expect(main.raw.prepare("SELECT slug, account_id FROM shard_inboxes ORDER BY slug").all()).toEqual(shorts.sort().map((s) => ({ slug: s, account_id: "carol" })));
  });
});
