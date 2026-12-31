// An AI agent setting the inbox up over MCP: who gets in, both generations of the protocol, and that every tool is held to what
// the dashboard is.

import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createWorker } from "../worker/app";
import { MAX_AGENT_KEYS } from "../worker/agent-keys";
import { toolList } from "../worker/agent-tools";
import { CALLS_PER_MINUTE, LEGACY, MODERN } from "../worker/routes/mcp";
import { migrate } from "../worker/schema";
import { ACCOUNT_TABLES } from "../worker/shard-move";
import type { Env } from "../worker/env";
import type { Extension } from "../worker/extension";
import { sqliteD1 } from "./helpers/d1";
import { ORIGIN, client, internet } from "./helpers/accounts";

afterEach(() => vi.unstubAllGlobals());

const SLACK = "https://hooks.slack.com/services/T000/B000/abcdefXYZ";

async function world(more: { categories?: number; shards?: boolean } = {}) {
  const net = internet((u) => (u.host === "hooks.slack.com" ? new Response("ok") : undefined));
  const { d1, raw } = sqliteD1();
  await migrate(d1);
  const state = { readOnly: null as string | null, off: false };
  const extension = {
    account: async (c: Context) => { const id = getCookie(c, "who"); return id ? { id, email: `${id}@example.com`, name: id } : null; },
    signOut: () => {},
    limits: async () => ({ inboxes: more.categories ?? 50, messageBytes: 65536, usage: { name: "t", inboxes_limit: more.categories ?? 50, messages_limit: 1000, messages_used: 0, retention_limit_days: 7 } }),
    allowance: async () => true, purge: async () => {}, readOnly: async () => state.readOnly, off: async () => state.off,
  } as unknown as Extension;
  const env = { DB: d1, EXTENSION: extension, EMAIL: { send: vi.fn() }, ...(more.shards ? { SHARD_ONE: sqliteD1().d1 } : {}) } as unknown as Env;
  const { as, request } = client(createApp(extension), env);
  const keyFor = async (who: string) => (await as(`who=${who}`)("/agent-keys", "POST", { name: "Laptop" })).body.agent_key as string;
  const rpc = (key: string | null, body: unknown, headers: Record<string, string> = {}) =>
    request("/v1/mcp", { method: "POST", headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const agent = (key: string) => async (name: string, args: unknown = {}) => {
    const r = await rpc(key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const { result, error } = (await r.json()) as any;
    if (error) return { failed: true, text: error.message as string, out: null as any };
    const text = result.content[0].text as string;
    return { failed: !!result.isError, text, out: result.isError ? null : JSON.parse(text) };
  };
  return { env, extension, raw, net, state, api: as("who=ada"), as, request, keyFor, rpc, agent };
}
const modern = (method: string, params: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) => ({
  body: { jsonrpc: "2.0", id: 7, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {}, ...meta } } },
  headers: { "mcp-protocol-version": MODERN, "mcp-method": method, ...(params.name ? { "mcp-name": String(params.name) } : {}) },
});

describe("who gets in", () => {
  it("only a live agent key, from anywhere but another web page", async () => {
    const w = await world();
    const key = await w.keyFor("ada");
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    expect((await w.rpc(key, list)).status).toBe(200);
    for (const bad of [null, "psa_nope", `psa_${"x".repeat(43)}`]) {
      const r = await w.rpc(bad, list);
      expect([r.status, r.headers.get("www-authenticate")]).toEqual([401, "Bearer"]);
    }
    expect((await w.rpc(key, list, { origin: "https://evil.example" })).status).toBe(403);
    expect((await w.request("/v1/mcp", { headers: { authorization: `Bearer ${key}` } })).status).toBe(405);
    // Neither does the other's job.
    const { inbox } = (await w.api("/inbox")).body;
    const read = (await w.api(`/inboxes/${inbox.id}/keys`, "POST", { scope: "read" })).body.api_key;
    expect((await w.rpc(read, list)).status).toBe(401);
    expect((await w.request(`/v1/inbox/${inbox.short}/messages`, { headers: { authorization: `Bearer ${key}` } })).status).toBe(401);
    expect((await w.request("/api/admin/inbox", { headers: { authorization: `Bearer ${key}` } })).status).toBe(401);
    // Kept only as a hash.
    expect(JSON.stringify(w.raw.prepare("SELECT * FROM agent_keys").all())).not.toContain(key);
    const [mine] = (await w.api("/agent-keys")).body.keys;
    expect(mine).toMatchObject({ name: "Laptop", prefix: key.slice(0, 10) });
    expect(mine.last_used_at).toBeGreaterThan(0);
    // Only its owner can take it back, and then it is over.
    expect((await w.as("who=bob")(`/agent-keys/${mine.id}`, "DELETE")).status).toBe(404);
    expect((await w.api(`/agent-keys/${mine.id}`, "DELETE")).status).toBe(200);
    expect((await w.rpc(key, list)).status).toBe(401);
  });

  it("stops at so many keys, and so many requests a minute", async () => {
    const w = await world();
    const key = await w.keyFor("ada");
    for (let i = 1; i < MAX_AGENT_KEYS; i++) await w.keyFor("ada");
    expect((await w.api("/agent-keys", "POST", {})).body.error.code).toBe("too_many_keys");
    expect(await w.keyFor("bob")).toMatch(/^psa_/);
    w.raw.exec("INSERT INTO rate_counters (key, count, expires_at) SELECT 'agent:' || id || ':' || (unixepoch() / 60), " + (CALLS_PER_MINUTE + 1) + ", 9e15 FROM agent_keys");
    expect((await w.rpc(key, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(429);
  });

  it("works for one owner without accounts, whose keys mean nothing with them", async () => {
    internet();
    const { d1 } = sqliteD1();
    await migrate(d1);
    const env = { DB: d1, EMAIL: { send: vi.fn() } } as unknown as Env;
    const { createAgentKey } = await import("../worker/agent-keys");
    const key = (await createAgentKey(env, "Mine"))!;
    const call = (e: Env) => client(createApp(e.EXTENSION), e).request("/v1/mcp", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_category", arguments: { name: "Leads" } } }) });
    expect(JSON.parse(((await (await call(env)).json()) as any).result.content[0].text)).toMatchObject({ name: "Leads" });
    expect((await call({ ...env, EXTENSION: {} as Extension })).status).toBe(401);
  });

  it("answers an agent looking for a way to sign in that there is none", async () => {
    const w = await world();
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    expect((await createWorker(w.extension).fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/v1/mcp`), w.env, ctx)).status).toBe(404);
  });
});

describe("the protocol", () => {
  it("serves clients that start with initialize", async () => {
    const w = await world();
    const key = await w.keyFor("ada");
    const start = (protocolVersion: string) => w.rpc(key, { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion, capabilities: {}, clientInfo: { name: "x", version: "1" } } });
    for (const v of LEGACY) expect(((await (await start(v)).json()) as any).result.protocolVersion).toBe(v);
    const first = await start("2024-11-05");
    expect(((await first.json()) as any).result).toMatchObject({ protocolVersion: LEGACY[0], capabilities: { tools: {} }, serverInfo: { name: "postsink" } });
    expect(first.headers.get("mcp-session-id")).toBeNull();
    const told = await w.rpc(key, { jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": LEGACY[0] });
    expect([told.status, await told.text()]).toEqual([202, ""]);
    const listed = (await (await w.rpc(key, { jsonrpc: "2.0", id: "a", method: "tools/list" }, { "mcp-protocol-version": LEGACY[0] })).json()) as any;
    expect([listed.id, listed.result.tools.length]).toEqual(["a", toolList.length]);
    expect(((await (await w.rpc(key, { jsonrpc: "2.0", id: 2, method: "resources/list" })).json()) as any).error.code).toBe(-32601);
  });

  it("serves clients whose requests describe themselves, and holds them to it", async () => {
    const w = await world();
    const key = await w.keyFor("ada");
    const send = async (m: ReturnType<typeof modern>, headers = {}) => { const r = await w.rpc(key, m.body, { ...m.headers, ...headers }); return { status: r.status, body: (await r.json()) as any }; };
    expect((await send(modern("server/discover"))).body.result).toMatchObject({ resultType: "complete", supportedVersions: [MODERN, ...LEGACY], capabilities: { tools: {} }, ttlMs: 300000, cacheScope: "private", _meta: { "io.modelcontextprotocol/serverInfo": { name: "postsink" } } });
    expect((await send(modern("tools/list"))).body.result).toMatchObject({ resultType: "complete", cacheScope: "private" });
    expect((await send(modern("tools/call", { name: "get_setup" }))).body.result).toMatchObject({ resultType: "complete" });
    expect((await send(modern("tools/call", { name: "get_setup" }), { "mcp-name": `=?base64?${btoa("get_setup")}?=` })).status).toBe(200);

    const refused = async (m: ReturnType<typeof modern>, headers = {}) => { const r = await send(m, headers); return [r.status, r.body.error.code]; };
    expect(await refused(modern("tools/list"), { "mcp-protocol-version": LEGACY[0] })).toEqual([400, -32020]);
    expect(await refused(modern("tools/list"), { "mcp-method": "tools/call" })).toEqual([400, -32020]);
    expect(await refused(modern("tools/call", { name: "get_setup" }), { "mcp-name": "delete_rule" })).toEqual([400, -32020]);
    expect(await refused(modern("tools/list", {}, { "io.modelcontextprotocol/clientCapabilities": undefined }))).toEqual([400, -32602]);
    expect(await refused(modern("tools/list", {}, { "io.modelcontextprotocol/protocolVersion": "1900-01-01" }), { "mcp-protocol-version": "1900-01-01" })).toEqual([400, -32022]);
    expect(await refused(modern("ping"))).toEqual([404, -32601]);
    expect(await refused(modern("tools/call", { name: "nope" }))).toEqual([400, -32602]);
  });

  it("refuses what isn't one JSON-RPC request", async () => {
    const w = await world();
    const key = await w.keyFor("ada");
    for (const body of ["{", "[]", "{}", { jsonrpc: "2.0", id: null, method: "ping" }, { jsonrpc: "2.0", id: 1, result: {} }]) expect((await w.rpc(key, body)).status).toBe(400);
    expect((await w.rpc(key, " ".repeat(256 * 1024 + 1))).status).toBe(413);
  });

  it("describes every tool with a closed schema", () => {
    expect(new Set(toolList.map((t) => t.name)).size).toBe(toolList.length);
    for (const t of toolList) {
      expect(t.name).toMatch(/^[a-z_]{1,64}$/);
      expect(t.inputSchema, t.name).toMatchObject({ type: "object", additionalProperties: false });
      for (const r of (t.inputSchema as { required?: string[] }).required ?? []) expect(Object.keys((t.inputSchema as any).properties)).toContain(r);
    }
  });
});

describe("setting the inbox up", () => {
  it("from nothing to posts that are filed and relayed", async () => {
    const w = await world({ shards: true });
    const go = w.agent(await w.keyFor("ada"));
    const empty = (await go("get_setup")).out;
    expect(empty).toMatchObject({ sources: [], categories: [], relays: [], plan: { categories_limit: 50 }, read_only: null });

    const bugs = (await go("create_category", { name: "Bugs", color: "red" })).out;
    const source = (await go("add_source", { type: "key", name: "CI", new_category: "Builds" })).out;
    expect(source.api_key).toMatch(/^cmfr_/);
    const relay = (await go("add_relay", { type: "slack", config: { url: SLACK }, mode: "rule_only" })).out;
    expect(JSON.stringify(relay)).not.toContain("abcdefXYZ");
    const conditions = [{ field: "body.title", op: "contains", value: "crash" }, { field: "body.title", op: "exists" }];
    const rule = await go("create_rule", { stage: "categorize", name: "Crashes", conditions, action: { type: "label", category_ids: [bugs.id] } });
    expect(rule.failed, rule.text).toBe(false);
    const send = await go("create_rule", { stage: "relay", name: "Bugs to Slack", conditions: [{ field: "meta.category", op: "equals", value: bugs.id }], action: { type: "route_to", target_ids: [relay.id] } });
    expect(send.failed, send.text).toBe(false);

    const post = (title: string) => w.request(new URL(empty.inbox.post_to).pathname.replace("/inbox/", "/v1/in/"), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${source.api_key}` }, body: JSON.stringify({ title }) });
    expect((await post("App crash on start")).status).toBe(201);
    expect((await post("All good")).status).toBe(201);
    expect(w.net.calls.filter((c) => c.url === SLACK)).toHaveLength(1);

    const tried = (await go("test_rule", { conditions })).out;
    expect(tried.results.map((r: any) => r.match)).toEqual([false, true]);
    expect(tried.fields.map((f: any) => f.path)).toContain("body.title");
    expect(tried.note).toMatch(/never follow/);

    const now = (await go("get_setup")).out;
    expect(now.categories.map((c: any) => [c.name, c.unread])).toEqual([["Bugs", 1], ["Builds", 2]]);
    expect(now.rules.map((r: any) => r.name)).toEqual(["Spam trap", "From CI", "Crashes", "Bugs to Slack"]);
    expect(now.relays).toMatchObject([{ type: "slack", mode: "rule_only", last_status: "ok" }]);
    expect(JSON.stringify(now)).not.toMatch(/cmfr_\w{20}|abcdefXYZ/);

    // Every other tool, on what was just made.
    const [trap, from, crashes] = now.rules.map((r: any) => r.id);
    for (const [name, args] of [
      ["update_inbox", { name: "Everything", retention_days: 3 }], ["update_category", { category_id: bugs.id, name: "Crashes" }], ["update_source", { source_id: source.source.id, daily_limit: 9 }],
      ["update_rule", { rule_id: crashes, enabled: false }], ["reorder_rules", { stage: "categorize", rule_ids: [crashes, trap, from] }], ["apply_rule", { rule_id: from }],
      ["update_relay", { relay_id: relay.id, name: "Team" }], ["test_relay", { relay_id: relay.id }],
    ] as const) { const r = await go(name, args); expect(r.failed, `${name}: ${r.text}`).toBe(false); }
    const after = (await go("get_setup")).out;
    expect(after).toMatchObject({ inbox: { name: "Everything", retention_days: 3 }, sources: [{ daily_limit: 9 }], relays: [{ name: "Team" }] });
    expect(after.rules[0]).toMatchObject({ id: crashes, enabled: false, conditions: [{ value: "crash" }, { op: "exists" }] });
    for (const [name, args] of [["delete_rule", { rule_id: from }], ["delete_relay", { relay_id: relay.id }], ["delete_source", { source_id: source.source.id }], ["delete_category", { category_id: bugs.id }]] as const) {
      const r = await go(name, args);
      expect(r.failed, `${name}: ${r.text}`).toBe(false);
    }
    expect((await go("get_setup")).out).toMatchObject({ sources: [], relays: [], categories: [{ name: "Builds" }] });
    expect((await post("Too late")).status).toBe(401);
  });

  it("says what is wrong instead of passing over it", async () => {
    const w = await world({ categories: 1 });
    const go = w.agent(await w.keyFor("ada"));
    expect((await go("create_category", { name: "A" })).failed).toBe(false);
    const cases: [string, unknown, RegExp][] = [
      ["create_category", { name: "B" }, /plan allows 1/],
      ["create_category", { title: "B" }, /has no title/],
      ["create_category", {}, /needs name/],
      ["add_source", { type: "carrier pigeon", name: "x" }, /type is one of/],
      ["add_source", { type: "website", name: "Shop" }, /Enter your website/],
      ["test_rule", { conditions: [{ field: "title", op: "equals", value: "x" }] }, /isn't a field/],
      ["test_rule", { conditions: "x" }, /has to be a list/],
      ["create_rule", { stage: "categorize", name: "x", conditions: [{ field: "raw", op: "exists" }], action: { type: "label", category_ids: ["gone"] } }, /isn't there any more/],
      ["create_rule", { stage: "drop", name: "x", conditions: [{ field: "body.a", op: "exists" }] }, /cannot be recovered/],
      ["delete_rule", { rule_id: ".." }, /isn't an id/],
      ["delete_source", { source_id: "../../x" }, /isn't an id/],
      ["read_messages", {}, /Unknown tool/],
    ];
    for (const [name, args, why] of cases) { const r = await go(name, args); expect([name, r.failed, r.text]).toEqual([name, true, expect.stringMatching(why)]); }
    expect((await go("create_rule", { stage: "drop", name: "x", conditions: [{ field: "body.a", op: "exists" }], confirm_permanent_loss: true })).failed).toBe(false);
  });

  it("only its owner's, and not when the account can't be changed", async () => {
    const w = await world();
    const ada = w.agent(await w.keyFor("ada")), bobKey = await w.keyFor("bob"), bob = w.agent(bobKey);
    const c = (await ada("create_category", { name: "Private" })).out;
    const s = (await ada("add_source", { type: "key", name: "Mine" })).out.source;
    const r = (await ada("add_relay", { type: "slack", config: { url: SLACK } })).out;
    const before = (await ada("get_setup")).text;
    expect((await bob("get_setup")).text).not.toContain("Private");
    for (const [name, args] of [
      ["update_category", { category_id: c.id, name: "Bob's" }], ["delete_category", { category_id: c.id }], ["update_source", { source_id: s.id, enabled: false }], ["delete_source", { source_id: s.id }],
      ["update_relay", { relay_id: r.id, enabled: false }], ["test_relay", { relay_id: r.id }], ["create_rule", { stage: "relay", name: "x", match_type: "everything", action: { type: "route_to", target_ids: [r.id] } }],
    ] as const) expect((await bob(name, args)).failed, name).toBe(true);
    await bob("delete_relay", { relay_id: r.id });
    expect((await ada("get_setup")).text).toBe(before);

    w.state.readOnly = "This account is closed.";
    expect(await bob("create_category", { name: "x" })).toMatchObject({ failed: true, text: "This account is closed." });
    expect((await bob("get_setup")).out.read_only).toBe("This account is closed.");
    // Its key can still be taken back.
    const api = w.as("who=bob");
    expect((await api("/agent-keys", "POST", {})).status).toBe(403);
    expect((await api(`/agent-keys/${(await api("/agent-keys")).body.keys[0].id}`, "DELETE")).status).toBe(200);
    w.state.off = true;
    expect((await w.rpc(await w.keyFor("ada").catch(() => "") || bobKey, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });
});

describe("breaking into someone else's inbox", () => {
  it("fails with every tool that takes an id, and leaves no trace", async () => {
    const w = await world();
    const ada = w.agent(await w.keyFor("ada")), bob = w.agent(await w.keyFor("bob"));
    const setUp = async (go: typeof ada, tag: string) => {
      const category = (await go("create_category", { name: `${tag} category` })).out.id as string;
      const made = (await go("add_source", { type: "key", name: `${tag} source` })).out;
      const relay = (await go("add_relay", { type: "slack", name: `${tag} relay`, config: { url: SLACK } })).out.id as string;
      const rule = (await go("create_rule", { stage: "categorize", name: `${tag} rule`, match_type: "everything", action: { type: "label", category_ids: [category] } })).out.id as string;
      return { category, source: made.source.id as string, key: made.api_key as string, relay, rule };
    };
    const hers = await setUp(ada, "ada"), his = await setUp(bob, "bob");
    const { inbox } = (await w.api("/inbox")).body;
    expect((await w.request(`/v1/in/${inbox.short}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${hers.key}` }, body: JSON.stringify({ title: "ada secret" }) })).status).toBe(201);
    const all = (who: string) => JSON.stringify(ACCOUNT_TABLES.map((p) => w.raw.prepare(`SELECT * FROM ${p.table} WHERE ${p.rows(p.table, "?1")} ORDER BY ${p.key.join(", ")}`).all(who)));
    const before = all("ada");
    expect(before).toContain("ada secret");
    const sent = w.net.calls.length;

    const label = { type: "label", category_ids: [hers.category] }, route = { type: "route_to", target_ids: [hers.relay] };
    const one = [{ field: "raw", op: "exists" }];
    const attacks: [string, Record<string, unknown>][] = [
      ["update_category", { category_id: hers.category, name: "x" }], ["delete_category", { category_id: hers.category }],
      ["add_source", { type: "key", name: "x", category_id: hers.category }],
      ["update_source", { source_id: hers.source, enabled: false }], ["delete_source", { source_id: hers.source }],
      ["create_rule", { stage: "categorize", name: "x", conditions: one, action: label }], ["create_rule", { stage: "relay", name: "x", match_type: "everything", action: route }],
      ["create_rule", { stage: "categorize", name: "x", conditions: one, action: { type: "spam" }, source_ids: [hers.source] }],
      ["update_rule", { rule_id: hers.rule, enabled: false }], ["update_rule", { rule_id: his.rule, action: label }], ["update_rule", { rule_id: his.rule, source_ids: [hers.source] }],
      ["delete_rule", { rule_id: hers.rule }], ["apply_rule", { rule_id: hers.rule }], ["reorder_rules", { stage: "categorize", rule_ids: [hers.rule] }],
      ["update_relay", { relay_id: hers.relay, enabled: false }], ["delete_relay", { relay_id: hers.relay }], ["test_relay", { relay_id: hers.relay }],
      ["test_rule", { conditions: [{ field: "raw", op: "contains", value: "secret" }], source_ids: [hers.source] }],
      // Naming the inbox itself, or slipping past the path.
      ["update_inbox", { id: inbox.id, name: "x" }], ["update_inbox", { inbox_id: inbox.id, name: "x" }], ["get_setup", { inbox_id: inbox.id }],
      ["delete_rule", { rule_id: `../../${inbox.id}/rules/${hers.rule}` }], ["delete_rule", { rule_id: `..%2f..%2f${inbox.id}` }], ["update_relay", { relay_id: "..", enabled: false }],
    ];
    // Whoever adds a tool that takes an id has to add it here.
    const takesId = toolList.filter((t) => /_ids?"/.test(JSON.stringify((t.inputSchema as { properties?: unknown }).properties ?? {}))).map((t) => t.name);
    expect(takesId.filter((name) => !attacks.some(([n]) => n === name))).toEqual([]);

    for (const [name, args] of attacks) {
      const r = await bob(name, args);
      expect(r.text, name).not.toMatch(/ada /);
      // These two answer as they would for an id that never was: with nothing.
      if (name === "test_rule") expect(r.out.results).toEqual([]);
      else if (!/^delete_(rule|relay)$/.test(name)) expect(r.failed, `${name} ${JSON.stringify(args)}: ${r.text}`).toBe(true);
    }
    expect(all("ada")).toBe(before);
    expect(w.net.calls.length).toBe(sent);
    // What Bob may do lands on Bob alone.
    expect((await bob("update_inbox", { name: "Bob's", status: "paused" })).failed).toBe(false);
    expect(all("ada")).toBe(before);
  });

  it("isn't left open by a key made before the owner locked everyone out", async () => {
    internet();
    const { d1 } = sqliteD1();
    await migrate(d1);
    const env = { DB: d1, EMAIL: { send: vi.fn() } } as unknown as Env;
    const { request, as } = client(createApp(), env);
    const enter = async (path: string, body: unknown, cookie = "") => { const r = await request(`/api/admin${path}`, { method: "POST", headers: { origin: ORIGIN, cookie, "content-type": "application/json" }, body: JSON.stringify(body) }); expect(r.status, path).toBe(200); return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "); };
    const works = async (key: string) => (await request("/v1/mcp", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) })).status;
    let cookie = await enter("/setup", { password: "first-long-Passw0rd-1" });
    const key = (await as(cookie)("/agent-keys", "POST", {})).body.agent_key;
    expect(await works(key)).toBe(200);
    cookie = await enter("/sign-out-everywhere", {}, cookie);
    expect(await works(key)).toBe(401);
    const next = (await as(cookie)("/agent-keys", "POST", {})).body.agent_key;
    expect(await works(next)).toBe(200);
    const { changePassword } = await import("../worker/auth");
    await changePassword(env, "x");
    expect(await works(next)).toBe(401);
  });
});
