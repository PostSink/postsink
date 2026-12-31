// Tests with several accounts. Used here with a stand-in extension, and by projects that provide a real one.

import type { Hono } from "hono";
import { expect, vi } from "vitest";
import type { Env } from "../../worker/env";

export const OPERATOR = { token: "operator-cf-token-do-not-use", resend: "re_operator_key_do_not_use_000" };
export const ALICE_TOKEN = "alice-cloudflare-token-0123456789abcdef";
export const ALICE_RESEND = "re_alice_key_0123456789abcdefgh";
export const ACCOUNT = "a".repeat(32);
export const ORIGIN = "https://app.example.com";

export interface Call { url: string; auth: string; body: string }

/** Cloudflare, Resend and any webhook. `more` answers first, for whatever else a test talks to. */
export function internet(more?: (url: URL, body: string) => Response | undefined | Promise<Response | undefined>) {
  const calls: Call[] = [];
  let hookStatus = 200;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const body = init.body === undefined ? "" : typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const u = new URL(String(url));
    calls.push({ url: u.href, auth: new Headers(init.headers).get("authorization") ?? "", body });
    const other = await more?.(u, body);
    if (other) return other;
    if (u.host === "api.cloudflare.com") {
      if (u.pathname.endsWith("/zones")) return Response.json({ success: true, result: [{ id: "z", name: "example.com", account: { id: ACCOUNT, name: "A" } }] });
      if (u.pathname.endsWith("/email/sending/subdomains")) return Response.json({ success: true, result: [{ name: "example.com", enabled: true }] });
      if (u.pathname.endsWith("/email/sending/send")) return Response.json({ success: true, result: { message_id: "cf-rest-1", delivered: ["x"] } });
      return Response.json({ success: true, result: [] });
    }
    if (u.host === "api.resend.com") return Response.json({ id: "rs-1", data: [] });
    return new Response("hook", { status: hookStatus });
  }));
  return { calls, failHooks: () => (hookStatus = 503) };
}

/** Sends requests to an assembled app, waiting out whatever they leave running. */
export function client(app: Hono<{ Bindings: Env }>, env: Env) {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
  const request = async (path: string, init: RequestInit = {}) => {
    const r = await app.request(`${ORIGIN}${path}`, init, env, ctx);
    await Promise.all(pending.splice(0));
    return r;
  };
  /** The dashboard's API, as whoever holds this cookie. */
  const as = (cookie: string) => async <T = any>(path: string, method = "GET", body?: unknown) => {
    const r = await request(`/api/admin${path}`, { method, headers: { cookie, origin: ORIGIN, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, body: (text ? JSON.parse(text) : null) as T }; // (a redirect has no body)
  };
  const send = (slug: string, key: string, body: unknown) => request(`/v1/in/${slug}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  return { request, as, send };
}

export interface Someone { id: string; cookie: string; api: ReturnType<ReturnType<typeof client>["as"]> }

export async function inboxFor(who: Someone, extra: Record<string, unknown> = {}) {
  const r = await who.api("/inboxes", "POST", { name: "Hooks", mode: "server", ...extra });
  expect(r.status, r.text).toBe(201);
  return { id: r.body.inbox.id as string, slug: r.body.inbox.slug as string, key: r.body.api_key as string };
}

interface Raw { prepare(sql: string): { all(...args: never[]): unknown[]; get(...args: never[]): unknown } }

export interface World {
  app: Hono<{ Bindings: Env }>;
  raw: Raw;
  net: ReturnType<typeof internet>;
  send: ReturnType<typeof client>["send"];
}

/** Everything that is one account's, as the database holds it. */
const snapshot = (raw: Raw, accountId: string) => JSON.stringify([
  raw.prepare("SELECT * FROM mappings WHERE user_id = ?").all(accountId as never),
  raw.prepare("SELECT * FROM messages WHERE mapping_id IN (SELECT id FROM mappings WHERE user_id = ?)").all(accountId as never),
  raw.prepare("SELECT * FROM destinations WHERE mapping_id IN (SELECT id FROM mappings WHERE user_id = ?)").all(accountId as never),
  raw.prepare("SELECT * FROM inbox_rules WHERE inbox_id IN (SELECT id FROM mappings WHERE user_id = ?)").all(accountId as never),
  raw.prepare("SELECT * FROM sources WHERE inbox_id IN (SELECT id FROM mappings WHERE user_id = ?)").all(accountId as never),
  raw.prepare("SELECT * FROM categories WHERE inbox_id IN (SELECT id FROM mappings WHERE user_id = ?)").all(accountId as never),
  raw.prepare("SELECT * FROM message_categories WHERE message_id IN (SELECT id FROM messages WHERE mapping_id IN (SELECT id FROM mappings WHERE user_id = ?))").all(accountId as never),
  raw.prepare("SELECT id, mapping_id, name, revoked_at FROM api_keys WHERE mapping_id IN (SELECT id FROM mappings WHERE user_id = ?)").all(accountId as never),
  raw.prepare("SELECT message_id, relay_id, state, attempts, manual FROM relay_jobs ORDER BY message_id, relay_id").all(),
  raw.prepare("SELECT key, value FROM settings WHERE key LIKE ?").all(`u:${accountId}:%` as never),
]);

/**
 * Alice with an inbox, a webhook relay, a message and a retry due; Bob with
 * an inbox and a message of his own. `connect` adds any further connection of Alice's.
 */
export async function twoAccounts<W extends World>(w: W, alice: Someone, bob: Someone, connect?: (alice: Someone) => Promise<void>) {
  await connect?.(alice);
  const inbox = await inboxFor(alice, { name: "AliceMarkerInbox" });
  const hook = (await alice.api(`/inboxes/${inbox.id}/destinations`, "POST", { type: "webhook", name: "AliceMarkerHook", config: { url: "https://hooks.alice.example/in" } })).body.destination.id as string;
  const rule = (await alice.api(`/inboxes/${inbox.id}/rules`, "POST", { stage: "relay", name: "AliceMarkerRule", conditions: [{ field: "body.note", op: "exists" }], action: { type: "route_to", target_ids: [hook] } })).body.rule.id as string;
  // Her one inbox, with a source, a category and a post in it.
  const one = (await alice.api("/inbox")).body.inbox as { id: string; slug: string };
  const made = (await alice.api(`/inboxes/${one.id}/sources`, "POST", { type: "key", name: "AliceMarkerSource", new_category: "AliceMarkerCategory" })).body as { source: { id: string }; category_id: string; api_key: string };
  await w.send(one.slug, made.api_key, { note: "AliceMarkerPost" });
  w.net.failHooks(); // leaves a retry scheduled, which nobody else may cancel or trigger
  const message = ((await (await w.send(inbox.slug, inbox.key, { note: "AliceMarkerMessage" })).json()) as { id: string }).id;
  const keyId = (w.raw.prepare("SELECT id FROM api_keys WHERE mapping_id = ?").get(inbox.id as never) as { id: string }).id;
  const bobInbox = await inboxFor(bob, { name: "Bob" });
  await w.send(bobInbox.slug, bobInbox.key, { note: "bobs own" });
  return { w, alice, bob, inbox, one: one.id, source: made.source.id, category: made.category_id, hook, rule, message, keyId, bobInbox };
}

/**
 * Bob tries every dashboard route there is, with Alice's ids. Nothing of hers may come back, change or be used.
 * `secrets` are further things of hers that must never appear.
 */
export async function expectNoReach(two: Awaited<ReturnType<typeof twoAccounts<World>>>, secrets: string[] = []) {
  const { w, alice, bob, inbox, one, source, category, hook, rule, message, keyId } = two;
  const before = snapshot(w.raw, alice.id);
  const routes = [...new Set(w.app.routes.filter((r) => r.method !== "ALL" && r.path.startsWith("/api/admin/")).map((r) => `${r.method} ${r.path.slice("/api/admin".length)}`))];
  expect(routes.length).toBeGreaterThan(40);
  w.net.calls.length = 0;

  const body = {
    id: inbox.id, ids: [message], add: [category], remove: [category], type: "key", category_id: category, source_ids: [source], action: "delete", inbox: inbox.id, target_id: hook, name: "x", enabled: false, scope: "read", read: true, archived: true, spam: true,
    email: "bob@example.com", domain: "example.com", account_id: ACCOUNT, status: "paused", scheme: "github", token: "bob-token-bob-token-bob-token", key: "re_bob_0123456789012345678", default_retention_days: 3, password: "irrelevant-password",
  };
  const query = `?inbox=${inbox.id}&search=AliceMarker&folder=all&category=${category}`;
  const hers = ["AliceMarker", alice.id, ALICE_TOKEN, ALICE_RESEND, inbox.slug, "hooks.alice", ...secrets];
  // Routes that disconnect or sign out would end Bob's own session or state; they go last.
  const last = (r: string) => /logout|sign-out-everywhere|DELETE \/(resend|cloudflare)/.test(r);
  for (const route of [...routes.filter((r) => !last(r)), ...routes.filter(last)]) {
    const [method, pattern] = route.split(" ");
    const path = pattern.replace(/:(\w+)/g, (_, param: string) => {
      if (param === "id" && /:(sourceId|categoryId)/.test(pattern)) return one;
      if (param === "sourceId") return source;
      if (param === "categoryId") return category;
      if (param === "id") return pattern.startsWith("/inboxes") ? inbox.id : pattern.startsWith("/messages") ? message : "some-id";
      if (param === "did") return hook;
      if (param === "keyId") return keyId;
      if (param === "name") return "example.com";
      if (param === "provider") return "resend";
      if (param === "email") return "alice@example.com";
      if (param === "ruleId") return rule;
      throw new Error(`A new route parameter (:${param}): say whose it is in this test, and check it is scoped. ${route}`);
    });
    const r = await bob.api(path + (method === "GET" ? query : ""), method, method === "GET" ? undefined : body);
    for (const leak of hers) expect(r.text, `${route} leaked ${leak}`).not.toContain(leak);
    // Anything addressing a particular inbox or message of Alice's says there is no such thing.
    if (/^\/(inboxes|messages)\/:id/.test(pattern)) expect(r.status, route).toBe(404);
    expect(snapshot(w.raw, alice.id), `${route} changed Alice's data`).toBe(before);
  }
  for (const call of w.net.calls) {
    for (const secret of [ALICE_TOKEN, ALICE_RESEND, OPERATOR.token, OPERATOR.resend, ...secrets]) {
      expect(call.auth).not.toContain(secret);
      expect(call.body).not.toContain(secret);
    }
    expect(call.url).not.toContain("hooks.alice");
  }
}
