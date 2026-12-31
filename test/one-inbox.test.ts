// One inbox for everything: every kind of sender posts to the same address, each is held to its own secret, and posts are filed
// under categories by rules.

import type { Context } from "hono";
import { getCookie, deleteCookie } from "hono/cookie";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../worker/app";
import { migrate } from "../worker/schema";
import type { Env } from "../worker/env";
import type { Extension } from "../worker/extension";
import type { Rule } from "../shared/rules";
import type { Category, Similar, Source } from "../shared/sources";
import { sqliteD1 } from "./helpers/d1";
import { client, internet } from "./helpers/accounts";

afterEach(() => vi.unstubAllGlobals());

const SITE = "https://shop.example";
const STRIPE_SECRET = "whsec_abcdefghijklmnop1234567890";
const enc = new TextEncoder();
async function hmacHex(secret: string, text: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function world(more: { inboxes?: number; defaultEmail?: string; env?: Partial<Env> } = {}) {
  const net = internet();
  const { d1, raw } = sqliteD1();
  await migrate(d1);
  const extension = {
    account: async (c: Context) => { const id = getCookie(c, "who"); return id ? { id, email: `${id}@example.com`, name: id } : null; },
    signOut: (c: Context) => void deleteCookie(c, "who"),
    sessionInfo: () => ({}),
    limits: async () => ({ inboxes: more.inboxes ?? 50, messageBytes: 65536, usage: { name: "t", inboxes_limit: 5, messages_limit: 10000, messages_used: 0, retention_limit_days: 7 } }),
    allowance: async () => true,
    ...(more.defaultEmail ? { defaultEmail: async () => more.defaultEmail, email: { send: async () => ({ id: "e" }), check: async () => null } } : {}),
    purge: async () => {},
    cloudflare: { available: () => false, state: async () => "none", token: async () => null, disconnect: async () => {} },
    retriesPerRun: 30,
  } as unknown as Extension;
  const env = { DB: d1, EXTENSION: extension, EMAIL: { send: vi.fn() }, ...more.env } as unknown as Env;
  const { as, request } = client(createApp(extension), env);
  const api = as("who=ada");
  const { inbox } = (await api("/inbox")).body as { inbox: { id: string; slug: string; short: string } };
  const at = `/inboxes/${inbox.id}`;
  const source = async (body: Record<string, unknown>) => {
    const r = await api(`${at}/sources`, "POST", body);
    expect(r.status, r.text).toBe(201);
    return r.body as { source: Source; category_id: string | null; api_key: string | null; secret: string | null };
  };
  const category = async (name: string) => ((await api(`${at}/categories`, "POST", { name })).body as { category: Category }).category.id;
  const rule = async (body: Record<string, unknown>) => {
    const r = await api(`${at}/rules`, "POST", { name: "Rule", ...body });
    expect(r.status, r.text).toBe(201);
    return (r.body as { rule: Rule }).rule.id;
  };
  const post = (body: unknown, headers: Record<string, string> = {}, query = "") => request(`/v1/in/${inbox.short}${query}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const form = (body: Record<string, string>, headers: Record<string, string> = {}) => post(body, { origin: SITE, ...headers });
  const github = async (secret: string, body: unknown, event = "issues", headers: Record<string, string> = {}) => {
    const text = JSON.stringify(body);
    return post(text, { "x-github-event": event, "x-hub-signature-256": `sha256=${await hmacHex(secret, text)}`, ...headers });
  };
  const stripe = async (secret: string, body: unknown) => {
    const [text, t] = [JSON.stringify(body), Math.floor(Date.now() / 1000)];
    return post(text, { "stripe-signature": `t=${t},v1=${await hmacHex(secret, `${t}.${text}`)}` });
  };
  const list = async (query = "") => ((await api(`/messages${query}`)).body as { messages: any[]; next_before: number | null });
  return { api, as, raw, net, request, inbox, at, source, category, rule, post, form, github, stripe, list };
}
type World = Awaited<ReturnType<typeof world>>;
const code = async (r: Response) => ((await r.json()) as { error?: { code: string } }).error?.code;
const everyone = async (w: World) => ({
  site: await w.source({ type: "website", name: "Shop", allowed_origins: [SITE] }),
  hub: await w.source({ type: "github", name: "GitHub" }),
  pay: await w.source({ type: "stripe", name: "Stripe", secret: STRIPE_SECRET }),
  script: await w.source({ type: "key", name: "Backup script" }),
  hook: await w.source({ type: "url", name: "Zapier" }),
});

describe("the one inbox", () => {
  it("is made once, the first time it is asked for, and takes nothing until it has a source", async () => {
    const w = await world();
    const again = await Promise.all([w.api("/inbox"), w.api("/inbox")]);
    for (const r of again) expect(r.body.inbox.id).toBe(w.inbox.id);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM mappings WHERE one = 1").get()).toEqual({ n: 1 });
    const r = await w.form({ a: "b" });
    expect([r.status, await code(r)]).toEqual([403, "no_sources"]);
    expect((await w.api(w.at, "DELETE")).status).toBe(400);
    // Nor can its address be changed from outside: it is in people's forms and webhooks.
    await w.api(w.at, "PATCH", { name: "Renamed", slug: "other", short: "other" });
    expect((await w.api("/inbox")).body.inbox).toMatchObject({ id: w.inbox.id, slug: w.inbox.slug, short: w.inbox.short });
  });

  it("makes only one when two tabs ask at the same moment", async () => {
    const w = await world();
    const bob = w.as("who=bob");
    const ids = (await Promise.all([bob("/inbox"), bob("/inbox"), bob("/inbox")])).map((r) => r.body.inbox.id);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).not.toBe(w.inbox.id);
  });

  it("takes a form, GitHub, Stripe, a key and a secret address at the same address, and knows which is which", async () => {
    const w = await world();
    const s = await everyone(w);
    expect((await w.form({ name: "Ada", message: "hi" })).status).toBe(201);
    expect((await w.github(s.hub.secret!, { action: "opened", issue: { number: 1, title: "Crash" }, repository: { full_name: "a/b" } })).status).toBe(201);
    expect((await w.stripe(STRIPE_SECRET, { type: "invoice.paid" })).status).toBe(201);
    expect((await w.post({ job: "backup" }, { authorization: `Bearer ${s.script.api_key}` })).status).toBe(201);
    expect((await w.post({ zap: "1" }, {}, `?key=${s.hook.api_key}`)).status).toBe(201);
    const { messages } = await w.list();
    expect(messages.map((m) => m.inbox_name).sort()).toEqual(["Backup script", "GitHub", "Shop", "Stripe", "Zapier"]);
    expect(messages.find((m) => m.inbox_name === "Shop").subject).toBe("[Shop] New message from Ada");
    expect((await w.api("/inbox")).body.sources.every((x: Source) => x.last_at)).toBe(true);
    // The full address works the same.
    expect((await w.request(`/v1/in/${w.inbox.slug}`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: '{"a":"1"}' })).status).toBe(201);
  });

  it("answers a form's preflight for the websites it allows and no other", async () => {
    const w = await world();
    await everyone(w);
    const ask = (origin: string) => w.request(`/v1/in/${w.inbox.short}`, { method: "OPTIONS", headers: { origin } });
    expect((await ask(SITE)).headers.get("access-control-allow-origin")).toBe(SITE);
    expect((await ask("https://evil.example")).status).toBe(403);
  });
});

describe("verifying the sender", () => {
  it("turns away what no source vouches for", async () => {
    const w = await world();
    const s = await everyone(w);
    expect(await code(await w.form({ a: "b" }, { origin: "https://evil.example" }))).toBe("origin_not_allowed");
    expect(await code(await w.post({ a: "b" }))).toBe("missing_api_key");
    expect(await code(await w.post({ a: "b" }, { authorization: "Bearer cmfr_nope" }))).toBe("invalid_api_key");
    // Each kind of key works in one place only.
    expect(await code(await w.post({ a: "b" }, {}, `?key=${s.script.api_key}`))).toBe("wrong_key_scope");
    expect(await code(await w.post({ a: "b" }, { authorization: `Bearer ${s.hook.api_key}` }))).toBe("wrong_key_scope");
    expect((await w.list()).messages).toHaveLength(0);
  });

  it("never lets a bad signature in by another way, even with a good key and an allowed website", async () => {
    const w = await world();
    const s = await everyone(w);
    for (const more of [{}, { authorization: `Bearer ${s.script.api_key}` }, { origin: SITE }] as Record<string, string>[]) {
      const r = await w.github("wrong-secret", { a: 1 }, "issues", more);
      expect([r.status, await code(r)]).toEqual([401, "invalid_signature"]);
    }
    expect((await w.stripe(STRIPE_SECRET + "x", { a: 1 })).status).toBe(401);
    expect((await w.list()).messages).toHaveLength(0);
    const spam = (await w.list("?folder=spam")).messages;
    expect(spam).toHaveLength(4);
    expect(spam.every((m) => m.error_code === "invalid_signature" && m.source_id)).toBe(true);
  });

  it("tells two repositories apart by whose secret fits", async () => {
    const w = await world();
    const a = await w.source({ type: "github", name: "Repo A", new_category: "A" });
    const b = await w.source({ type: "github", name: "Repo B", new_category: "B" });
    await w.github(b.secret!, { n: 1 });
    await w.github(a.secret!, { n: 2 });
    expect((await w.list(`?category=${b.category_id}`)).messages.map((m) => m.source_id)).toEqual([b.source.id]);
    expect((await w.list(`?category=${a.category_id}`)).messages.map((m) => m.source_id)).toEqual([a.source.id]);
  });

  it("stops a source that is switched off, removed or given a new key", async () => {
    const w = await world();
    const s = await everyone(w);
    const say = (key: string) => w.post({ a: 1 }, { authorization: `Bearer ${key}` });
    const turned = `${w.at}/sources/${s.script.source.id}`;
    await w.api(turned, "PATCH", { enabled: false });
    expect(await code(await say(s.script.api_key!))).toBe("mapping_paused");
    await w.api(turned, "PATCH", { enabled: true });
    const fresh = (await w.api(`${turned}/rotate`, "POST")).body.api_key as string;
    expect(await code(await say(s.script.api_key!))).toBe("invalid_api_key");
    expect((await say(fresh)).status).toBe(201);
    await w.api(turned, "DELETE");
    expect(await code(await say(fresh))).toBe("invalid_api_key");
    // What it sent is still there.
    expect((await w.list()).messages).toHaveLength(1);
  });

  it("asks for Turnstile only on the website that has it", async () => {
    const w = await world();
    const s = await everyone(w);
    await w.api(`${w.at}/sources/${s.site.source.id}`, "PATCH", { turnstile_secret: "0x4AAAsecret" });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: false })));
    expect(await code(await w.form({ a: "b" }))).toBe("captcha_failed");
    expect((await w.stripe(STRIPE_SECRET, { a: 1 })).status).toBe(201);
    expect(JSON.stringify((await w.api("/inbox")).body)).not.toContain("0x4AAAsecret");
    expect(w.raw.prepare("SELECT turnstile_secret AS t FROM sources WHERE type = 'website'").get()).not.toEqual({ t: "0x4AAAsecret" });
  });

  it("counts limits per source, so a flood of forms doesn't stop Stripe", async () => {
    const w = await world();
    await everyone(w);
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await w.form({ n: String(i) }, { "cf-connecting-ip": "203.0.113.5" })).status);
    expect(statuses.slice(-2)).toEqual([429, 429]);
    expect((await w.stripe(STRIPE_SECRET, { a: 1 })).status).toBe(201);
  });

  it("refuses to keep a secret that can't be right, and never shows one again", async () => {
    const w = await world();
    for (const bad of [{ type: "stripe", name: "S" }, { type: "stripe", name: "S", secret: "nope" }, { type: "website", name: "W" }, { type: "website", name: "W", allowed_origins: ["not a site"] }, { type: "fax", name: "F" }]) {
      expect((await w.api(`${w.at}/sources`, "POST", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    const hub = await w.source({ type: "github", name: "GitHub" });
    expect((await w.api("/inbox")).text).not.toContain(hub.secret!);
  });
});

describe("rules in one inbox", () => {
  it("drops before a secret is checked, but a rule about who sent it waits until that is known", async () => {
    const w = await world();
    const s = await everyone(w);
    const drop = (body: Record<string, unknown>) => w.rule({ stage: "drop", action: { type: "drop" }, confirm: true, ...body });
    await drop({ conditions: [{ field: "body.kind", op: "equals", value: "noise" }] });
    await drop({ conditions: [{ field: "body.kind", op: "equals", value: "quiet" }], source_ids: [s.hub.source.id] });
    // A forged one matching the first rule is dropped as if it had got in, and leaves no failed check behind.
    expect((await w.github("wrong", { kind: "noise" })).status).toBe(201);
    expect((await w.github("wrong", { kind: "quiet" })).status).toBe(401);
    expect((await w.github(s.hub.secret!, { kind: "quiet" })).status).toBe(201);
    expect((await w.stripe(STRIPE_SECRET, { kind: "quiet" })).status).toBe(201);
    expect((await w.list()).messages.map((m) => m.inbox_name)).toEqual(["Stripe"]);
    expect((await w.list("?folder=spam")).messages).toHaveLength(1);
  });

  it("holds only the sources a check is for to it", async () => {
    const w = await world();
    const s = await everyone(w);
    await w.rule({ stage: "check", conditions: [{ field: "body.message", op: "blank" }], action: { type: "reject", message: "Write something" }, source_ids: [s.site.source.id] });
    expect((await w.form({ name: "Ada" })).status).toBe(422);
    expect((await w.stripe(STRIPE_SECRET, { type: "x" })).status).toBe(201);
  });

  it("looks for the spam trap in websites' posts only, and shows a webhook's field of that name", async () => {
    const w = await world();
    const s = await everyone(w);
    await w.form({ name: "Bot", website: "http://spam.example" });
    await w.post({ company: "Acme", website: "https://acme.example" }, { authorization: `Bearer ${s.script.api_key}` });
    expect((await w.list("?folder=spam")).messages.map((m) => m.error_code)).toEqual(["honeypot"]);
    const [kept] = (await w.list()).messages;
    expect(kept.payload).toContainEqual(["website", "https://acme.example"]);
  });

  it("puts a post in every category that matches, and still sorts out spam and archive", async () => {
    const w = await world();
    const s = await everyone(w);
    const [orders, big, all] = [await w.category("Orders"), await w.category("Big"), await w.category("Everything")];
    const label = (ids: string[], conditions: unknown[], more = {}) => w.rule({ stage: "categorize", conditions, action: { type: "label", category_ids: ids }, ...more });
    await label([orders], [{ field: "body.type", op: "equals", value: "order" }]);
    await label([big], [{ field: "body.total", op: "gt", value: "100" }]);
    await label([all], [], { match_type: "everything", source_ids: [s.script.source.id] });
    await w.rule({ stage: "categorize", conditions: [{ field: "body.total", op: "equals", value: "0" }], action: { type: "archive" } });
    const send = (body: unknown) => w.post(body, { authorization: `Bearer ${s.script.api_key}` });
    await send({ type: "order", total: 500 });
    await send({ type: "order", total: 0 });
    await w.form({ type: "order" });
    const names = (m: any) => m.categories.length;
    expect((await w.list()).messages.map(names)).toEqual([1, 3]);
    expect((await w.list("?folder=archived")).messages.map(names)).toEqual([2]);
    expect((await w.list(`?category=${big}`)).messages).toHaveLength(1);
    // Only a relay rule and one that files things may be for everything, and only a relay rule can ask about categories.
    expect((await w.api(`${w.at}/rules`, "POST", { stage: "categorize", name: "x", match_type: "everything", action: { type: "spam" } })).status).toBe(400);
    expect((await w.api(`${w.at}/rules`, "POST", { stage: "check", name: "x", conditions: [{ field: "meta.category", op: "equals", value: big }], action: { type: "reject" } })).status).toBe(400);
    expect((await w.api(`${w.at}/rules`, "POST", { stage: "categorize", name: "x", match_type: "everything", action: { type: "label", category_ids: ["nope"] } })).status).toBe(400);
  });

  it("relays by category, by not being in one, and by source", async () => {
    const w = await world();
    const s = await everyone(w);
    const payments = await w.category("Payments");
    await w.rule({ stage: "categorize", match_type: "everything", source_ids: [s.pay.source.id], action: { type: "label", category_ids: [payments] } });
    const hook = async (name: string) => (await w.api(`${w.at}/destinations`, "POST", { type: "webhook", name, mode: "rule_only", config: { url: `https://${name}.example/in` } })).body.destination.id as string;
    const [finance, rest, repo] = [await hook("finance"), await hook("rest"), await hook("repo")];
    const relay = (id: string, body: Record<string, unknown>) => w.rule({ stage: "relay", action: { type: "route_to", target_ids: [id] }, ...body });
    await relay(finance, { conditions: [{ field: "meta.category", op: "equals", value: payments }] });
    await relay(rest, { conditions: [{ field: "meta.category", op: "not_equals", value: payments }] });
    await relay(repo, { match_type: "everything", source_ids: [s.hub.source.id] });
    const to = () => w.net.calls.splice(0).map((x) => new URL(x.url).host.split(".")[0]).sort();
    await w.stripe(STRIPE_SECRET, { a: 1 });
    expect(to()).toEqual(["finance"]);
    await w.form({ a: "1" });
    expect(to()).toEqual(["rest"]);
    await w.github(s.hub.secret!, { a: 1 });
    expect(to()).toEqual(["repo", "rest"]);
  });

  it("switches off what was only about something that is gone, and never widens it", async () => {
    const w = await world();
    const s = await everyone(w);
    const [a, b] = [await w.category("A"), await w.category("B")];
    const label = (ids: string[], source_ids: string[]) => w.rule({ stage: "categorize", match_type: "everything", action: { type: "label", category_ids: ids }, source_ids });
    const [one, both, scoped] = [await label([a], []), await label([a, b], []), await label([b], [s.hook.source.id])];
    await w.form({ x: "1" });
    await w.api(`${w.at}/categories/${a}`, "DELETE");
    await w.api(`${w.at}/sources/${s.hook.source.id}`, "DELETE");
    const rules = new Map(((await w.api(`${w.at}/rules`)).body.rules as Rule[]).map((r) => [r.id, r]));
    expect(rules.get(one)!.enabled).toBe(false);
    expect(rules.get(both)).toMatchObject({ enabled: true, action: { category_ids: [b] } });
    expect(rules.get(scoped)!.enabled).toBe(false);
    expect(rules.get(scoped)!.source_ids).not.toEqual([]);
    const { messages } = await w.list();
    expect(messages.map((m) => m.categories)).toEqual([[b]]);
  });
});

describe("categories", () => {
  it("are added and removed by hand, listed a page at a time and counted while unread", async () => {
    const w = await world();
    const s = await everyone(w);
    const vip = await w.category("VIP");
    for (let i = 0; i < 5; i++) { await w.post({ i }, { authorization: `Bearer ${s.script.api_key}` }); await new Promise((r) => setTimeout(r, 2)); }
    const ids = (await w.list()).messages.map((m) => m.id);
    await w.api("/messages/bulk/categories", "POST", { ids: ids.slice(0, 4), add: [vip] });
    const page = await w.list(`?category=${vip}&limit=3`);
    const rest = await w.list(`?category=${vip}&limit=3&before=${page.next_before}`);
    expect([...page.messages, ...rest.messages].map((m) => m.id)).toEqual(ids.slice(0, 4));
    expect(rest.next_before).toBeNull();
    const unread = async () => ((await w.api("/inbox")).body.categories as Category[])[0].unread;
    expect(await unread()).toBe(4);
    await w.api("/messages/bulk/categories", "POST", { ids: [ids[0]], remove: [vip] });
    expect(await unread()).toBe(3);
    await w.api("/messages/read-all", "POST", { category: vip });
    expect(await unread()).toBe(0);
    expect((await w.list("?unread=1")).messages).toHaveLength(2);
  });

  it("have to have a name of their own, and stop at the plan's number", async () => {
    const w = await world({ inboxes: 2 });
    await w.category("One");
    expect((await w.api(`${w.at}/categories`, "POST", { name: "one" })).status).toBe(400);
    expect((await w.api(`${w.at}/categories`, "POST", { name: " " })).status).toBe(400);
    await w.category("Two");
    const r = await w.api(`${w.at}/categories`, "POST", { name: "Three" });
    expect([r.status, r.body.error.code]).toEqual([403, "plan_limit"]);
    // What Usage shows against that number.
    expect((await w.api("/instance")).body.instance.inboxes).toBe(2);
    // A source that asks for one more isn't half made.
    expect((await w.api(`${w.at}/sources`, "POST", { type: "key", name: "K", new_category: "Three" })).status).toBe(403);
    expect((await w.api("/inbox")).body.sources).toEqual([]);
  });

  it("can be read over the API by name", async () => {
    const w = await world();
    const s = await w.source({ type: "key", name: "Script", new_category: "Jobs" });
    const other = await w.source({ type: "key", name: "Other" });
    await w.post({ a: 1 }, { authorization: `Bearer ${s.api_key}` });
    await w.post({ a: 2 }, { authorization: `Bearer ${other.api_key}` });
    const key = (await w.api(`${w.at}/keys`, "POST", { scope: "read" })).body.api_key as string;
    expect((await w.api(`${w.at}/keys`, "POST", { scope: "send" })).status).toBe(400);
    const read = async (q: string) => ((await (await w.request(`/v1/inbox/${w.inbox.slug}/messages${q}`, { headers: { authorization: `Bearer ${key}` } })).json()) as { messages: any[] }).messages;
    expect(await read("")).toHaveLength(2);
    expect(await read("?category=jobs")).toMatchObject([{ source: "Script", categories: ["Jobs"], fields: { a: "1" } }]);
  });
});

describe("categorize similar", () => {
  const similar = async (w: World, ids: string[]) => (await w.api("/messages/bulk/similar", "POST", { ids })).body as Similar;
  const suggested = (x: Similar) => x.traits.filter((t) => t.suggested).map((t) => [t.condition.field, t.condition.value]);

  it("finds the source, and what kind of event when that tells them apart from the source's others", async () => {
    const w = await world();
    const s = await everyone(w);
    for (const [event, n] of [["issues", 1], ["issues", 2], ["issues", 3], ["push", 4]] as const) await w.github(s.hub.secret!, { n }, event);
    await w.form({ a: "x" });
    const issues = (await w.list()).messages.filter((m) => m.event?.includes("issues")).map((m) => m.id);
    const found = await similar(w, issues.slice(0, 2));
    expect(suggested(found)).toEqual([["meta.source", s.hub.source.id], ["header.x-github-event", "issues"]]);
    const all = found.traits.flatMap((t, i) => (t.suggested ? [i] : []));
    expect(found.others.filter((o) => all.every((i) => o.has.includes(i))).map((o) => o.id)).toEqual([issues[2]]);
  });

  it("finds the same visitor without ever keeping the address", async () => {
    const w = await world();
    await everyone(w);
    const from = (ip: string, body: Record<string, string>) => w.form(body, { "cf-connecting-ip": ip });
    await from("203.0.113.7", { message: "one" });
    await from("203.0.113.7", { message: "two" });
    await from("198.51.100.1", { message: "three" });
    // By what they say: posts that arrive in the same millisecond can be listed either way round.
    const listed = (await w.list()).messages;
    const [first, second, third] = ["one", "two", "three"].map((said) => listed.find((m) => m.payload[0][1] === said)!);
    const trait = (await similar(w, [first.id, second.id])).traits.find((t) => t.condition.field === "meta.visitor")!;
    expect(trait).toBeTruthy();
    expect((await similar(w, [first.id, third.id])).traits.some((t) => t.condition.field === "meta.visitor")).toBe(false);
    expect(w.raw.prepare("SELECT * FROM messages").all().some((m) => JSON.stringify(m).includes("203.0.113.7"))).toBe(false);
    // The rule made from it catches the next one from there.
    const nuisance = await w.category("Nuisance");
    await w.rule({ stage: "categorize", conditions: [trait.condition], action: { type: "label", category_ids: [nuisance] } });
    await from("203.0.113.7", { message: "four" });
    await from("198.51.100.1", { message: "five" });
    expect((await w.list(`?category=${nuisance}`)).messages.map((m) => m.payload[0][1])).toEqual(["four"]);
  });

  it("finds a field they share, and people at one company but not at a free mail service", async () => {
    const w = await world();
    await everyone(w);
    await w.form({ email: "ada@acme.example", topic: "Billing", message: "a" });
    await w.form({ email: "bob@acme.example", topic: "Billing", message: "b" });
    await w.form({ email: "cy@gmail.com", topic: "Sales", message: "c" });
    await w.form({ email: "di@gmail.com", topic: "Sales", message: "d" });
    const listed = (await w.list()).messages;
    const ids = ["a", "b", "c", "d"].map((said) => listed.find((m) => m.payload.some(([k, v]: [string, unknown]) => k === "message" && v === said))!.id);
    const acme = await similar(w, ids.slice(0, 2));
    expect(suggested(acme).at(-1)).toEqual(["body.topic", "Billing"]);
    expect(acme.traits.some((t) => t.condition.op === "ends_with" && t.condition.value === "@acme.example")).toBe(true);
    expect((await similar(w, ids.slice(2))).traits.some((t) => t.condition.op === "ends_with")).toBe(false);
    // Nothing in common but where they were posted.
    expect(suggested(await similar(w, [ids[0], ids[2]])).map(([f]) => f)).toEqual(["meta.source"]);
  });

  it("files the posts that are already here, and says how many", async () => {
    const w = await world();
    const s = await everyone(w);
    for (let i = 0; i < 4; i++) await w.github(s.hub.secret!, { i }, i % 2 ? "push" : "issues");
    const issues = await w.category("Issues");
    const id = await w.rule({ stage: "categorize", conditions: [{ field: "header.x-github-event", op: "equals", value: "issues" }], action: { type: "label", category_ids: [issues] } });
    expect((await w.api(`${w.at}/rules/${id}/apply`, "POST")).body).toMatchObject({ matched: 2, next: null });
    expect((await w.list(`?category=${issues}`)).messages).toHaveLength(2);
  });

  it("compares nothing of another account's", async () => {
    const w = await world();
    await everyone(w);
    await w.form({ topic: "Private" });
    const [m] = (await w.list()).messages;
    const r = await w.as("who=bob")("/messages/bulk/similar", "POST", { ids: [m.id] });
    expect(r.body).toMatchObject({ traits: [], others: [] });
  });
});

describe("inboxes from before", () => {
  it("keep taking posts at their own address, and show among all posts", async () => {
    const w = await world();
    const old = (await w.api("/inboxes", "POST", { name: "Old hooks", mode: "server" })).body as { inbox: { slug: string }; api_key: string };
    const r = await w.request(`/v1/in/${old.inbox.slug}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${old.api_key}` }, body: '{"a":1}' });
    expect(r.status).toBe(201);
    expect((await w.list()).messages).toMatchObject([{ inbox_name: "Old hooks", source_id: null, categories: [] }]);
    // Its key is no way into the one inbox.
    expect(await code(await w.post({ a: 1 }, { authorization: `Bearer ${old.api_key}` }))).toBe("invalid_api_key");
  });
});

