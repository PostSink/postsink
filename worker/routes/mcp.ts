// The Model Context Protocol over HTTP, at POST /v1/mcp: how an AI agent with an agent key sets the inbox up (agent-tools.ts).
//
// Every request stands alone: no session, no stream, one JSON answer. Two generations of clients are served. From 2026-07-28 on a
// request says its version itself (in `_meta`, and in headers that have to agree with it); earlier ones start with `initialize`.

import { Hono, type Context } from "hono";
import type { Env } from "../env";
import { VERSION } from "../env";
import { agentKeySeen, findAgentKey } from "../agent-keys";
import { INSTRUCTIONS, TOOLS, ToolError, runTool, toolList } from "../agent-tools";
import { PayloadError, readCapped } from "../payload";
import { hit } from "../ratelimit";
import { accountEnv } from "../shards";

export const mcp = new Hono<{ Bindings: Env }>();
type Ctx = Context<{ Bindings: Env }>;
type Obj = Record<string, unknown>;

export const MODERN = "2026-07-28";
export const LEGACY = ["2025-11-25", "2025-06-18"];
/** Requests one key may make a minute. */
export const CALLS_PER_MINUTE = 120;
const MAX_BODY = 256 * 1024;

const PARSE = -32700, INVALID = -32600, NO_METHOD = -32601, BAD_PARAMS = -32602, MISMATCH = -32020, UNSUPPORTED = -32022;
const META = "io.modelcontextprotocol/";
const SERVER = { name: "postsink", title: "PostSink", version: VERSION };
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...(body === null ? {} : { "content-type": "application/json" }), "cache-control": "no-store", ...headers } });
const failure = (status: number, id: unknown, code: number, message: string, data?: unknown, headers?: Record<string, string>) =>
  answer(status, { jsonrpc: "2.0", ...(id === undefined ? {} : { id }), error: { code, message, ...(data === undefined ? {} : { data }) } }, headers);

/** A header that can't be plain text is sent as =?base64?…?=. */
function headerValue(raw: string | undefined): string | undefined {
  const m = raw === undefined ? null : /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(raw);
  if (!m) return raw;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(m[1]), (ch) => ch.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

/** What a request of the current generation gets wrong about itself, or null. */
function misdescribed(c: Ctx, id: unknown, method: string, params: Obj, meta: Obj): Response | null {
  const version = meta[`${META}protocolVersion`];
  const header = c.req.header("MCP-Protocol-Version");
  if (typeof version !== "string") return failure(400, id, BAD_PARAMS, `params._meta["${META}protocolVersion"] is missing.`);
  if (header !== version) return failure(400, id, MISMATCH, `Header mismatch: MCP-Protocol-Version is '${header ?? ""}' and the body says '${version}'.`);
  if (version !== MODERN) return failure(400, id, UNSUPPORTED, "Unsupported protocol version", { supported: [MODERN, ...LEGACY], requested: version });
  if (!isObj(meta[`${META}clientCapabilities`])) return failure(400, id, BAD_PARAMS, `params._meta["${META}clientCapabilities"] is missing.`);
  if (c.req.header("Mcp-Method") !== method) return failure(400, id, MISMATCH, "Header mismatch: Mcp-Method isn't the body's method.");
  if (method === "tools/call" && headerValue(c.req.header("Mcp-Name")) !== params.name) return failure(400, id, MISMATCH, "Header mismatch: Mcp-Name isn't the tool the body names.");
  return null;
}

mcp.post("/", async (c) => {
  // Agents aren't web pages. A page elsewhere has no business here, whatever key it holds.
  const origin = c.req.header("Origin");
  const here = new URL(c.req.url).origin;
  if (origin && origin !== here) return failure(403, undefined, INVALID, "Cross-origin request blocked");

  const token = /^Bearer\s+(\S+)$/i.exec(c.req.header("Authorization") ?? "")?.[1];
  const key = token ? await findAgentKey(c.env, token) : null;
  const refused = () => failure(401, undefined, INVALID, "Send an agent key as 'Authorization: Bearer psa_…'. Make one in PostSink under Account settings → AI agents.", undefined, { "WWW-Authenticate": "Bearer" });
  if (!key) return refused();
  // From here on, the key's owner's: their shard and nothing of the operator's.
  const env = await accountEnv(c.env, key.account_id);
  if (env.TENANT !== undefined && (await env.EXTENSION?.off?.(env, env.TENANT))) return refused();
  const rl = await hit(c.env, `agent:${key.id}`, 60, CALLS_PER_MINUTE);
  if (rl.count > CALLS_PER_MINUTE) return failure(429, undefined, INVALID, "Too many requests, try again shortly.", undefined, { "Retry-After": String(rl.resetIn) });
  const seen = agentKeySeen(c.env, key);
  if (seen) c.executionCtx.waitUntil(seen.run());

  let msg: unknown;
  try {
    msg = JSON.parse(new TextDecoder().decode(await readCapped(c.req.raw, MAX_BODY)));
  } catch (e) {
    return e instanceof PayloadError ? failure(e.status, undefined, INVALID, e.message) : failure(400, undefined, PARSE, "That isn't JSON.");
  }
  if (!isObj(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return failure(400, undefined, INVALID, "Send one JSON-RPC 2.0 request.");
  const { method, id } = msg;
  // A notification: nothing here waits for one.
  if (id === undefined) return answer(202, null);
  if (typeof id !== "string" && typeof id !== "number") return failure(400, undefined, INVALID, "id has to be a string or a number.");
  const params = isObj(msg.params) ? msg.params : {};
  const meta = isObj(params._meta) ? params._meta : {};

  const version = c.req.header("MCP-Protocol-Version");
  const modern = method !== "initialize" && (meta[`${META}protocolVersion`] !== undefined || method === "server/discover" || (version !== undefined && !LEGACY.includes(version)));
  if (modern) {
    const wrong = misdescribed(c, id, method, params, meta);
    if (wrong) return wrong;
  }
  const result = (r: Obj) => answer(200, { jsonrpc: "2.0", id, result: modern ? { resultType: "complete", ...r, _meta: { [`${META}serverInfo`]: SERVER } } : r });
  const kept = modern ? { ttlMs: 300_000, cacheScope: "private" } : {};

  switch (method) {
    case "initialize":
      return result({ protocolVersion: LEGACY.find((v) => v === params.protocolVersion) ?? LEGACY[0], capabilities: { tools: {} }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    case "server/discover":
      return result({ supportedVersions: [MODERN, ...LEGACY], capabilities: { tools: {} }, instructions: INSTRUCTIONS, ...kept });
    case "tools/list":
      return result({ tools: toolList, ...kept });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return failure(modern ? 400 : 200, id, BAD_PARAMS, `Unknown tool: ${String(params.name)}`);
      if (params.arguments !== undefined && !isObj(params.arguments)) return failure(modern ? 400 : 200, id, BAD_PARAMS, "arguments has to be an object.");
      try {
        const out = await runTool(tool, params.arguments ?? {}, env, c.executionCtx as ExecutionContext, here);
        return result({ content: [{ type: "text", text: JSON.stringify(out) }] });
      } catch (e) {
        if (e instanceof ToolError) return result({ content: [{ type: "text", text: e.message }], isError: true });
        throw e;
      }
    }
    case "ping":
      if (!modern) return result({});
  }
  return failure(modern ? 404 : 200, id, NO_METHOD, "Method not found");
});

mcp.all("/", () => failure(405, undefined, INVALID, "Use POST.", undefined, { Allow: "POST" }));
