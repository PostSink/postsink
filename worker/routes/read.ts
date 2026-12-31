import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../env";
import { sha256Hex } from "../crypto";
import { getInboxBySlug, keySeen, type InternalInbox } from "../inboxes";
import { hit } from "../ratelimit";
import { envFor } from "../shards";
import { asSource, ownSources, type InternalSource } from "../sources";
import { categoriesOf, listCategories } from "../categories";
import { pageThatFits, viewRow, SOURCE_COLUMNS, type SourceRow } from "../view";

/**
 * Read access over REST, so whatever posts into an inbox (a script, a job) can also consume it as a queue:
 *   GET   /v1/inbox/:id/messages?unread=1&category=Orders&limit=50&before=<cursor>
 *   GET   /v1/inbox/:id/messages/:messageId
 *   PATCH /v1/inbox/:id/messages/:messageId   {"read": true}
 * It needs a **read** key for that same inbox (`Authorization: Bearer cmfr_…`). Send keys are refused here and read keys are
 * refused by `/v1/send`. There are no CORS headers: this is for servers, and the data includes senders' contact details.
 */
export const readApi = new Hono<{ Bindings: Env }>();
type Ctx = Context<{ Bindings: Env }>;

/** Calls one read key may make a minute. */
export const READS_PER_MINUTE = 120;

const fail = (status: number, code: string, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ ok: false, error: { code, message } }), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const done = (body: unknown) => new Response(JSON.stringify({ ok: true, ...(body as object) }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** Resolves the inbox and checks the caller holds a live read key for it. Returns a Response when the request must stop. */
async function authorize(c: Ctx): Promise<{ inbox: InternalInbox; env: Env } | Response> {
  const inbox = await getInboxBySlug(c.env, c.req.param("slug") ?? "");
  if (!inbox) return fail(404, "not_found", "Inbox not found.");
  // From here on, the inbox owner's: their shard (shards.ts) and nothing of the operator's.
  const env = await envFor(c.env, inbox._owner);
  if (env.TENANT && (await env.EXTENSION?.off?.(env, env.TENANT))) return fail(404, "not_found", "Inbox not found.");
  const m = /^Bearer\s+(\S+)$/i.exec(c.req.header("Authorization") ?? "");
  const key = m?.[1] ?? c.req.header("X-API-Key");
  if (!key) return fail(401, "missing_api_key", "Send your read key as 'Authorization: Bearer <key>'.");
  const row = await env.DB.prepare("SELECT id, mapping_id, revoked_at, scope, last_used_at FROM api_keys WHERE key_hash = ?")
    .bind(await sha256Hex(key))
    .first<{ id: string; mapping_id: string; revoked_at: number | null; scope: string; last_used_at: number | null }>();
  if (!row || row.mapping_id !== inbox.id || row.revoked_at) return fail(401, "invalid_api_key", "Invalid or revoked API key.");
  if (row.scope !== "read") return fail(403, "wrong_key_scope", "This is a send key. Create a read key to read messages.");
  const rl = await hit(c.env, `read:${row.id}`, 60, READS_PER_MINUTE);
  if (rl.count > READS_PER_MINUTE) return fail(429, "rate_limited", "Too many requests, try again shortly.", { "retry-after": String(rl.resetIn) });
  const seen = keySeen(env, row);
  if (seen) c.executionCtx.waitUntil(seen.run());
  return { inbox, env };
}

type Row = SourceRow & { id: string; read_at: number | null; starred: number; source_id: string | null; created_at: number };

/** What every message of a page is shown with: the names of its source and categories. */
async function namesFor(env: Env, inbox: InternalInbox, rows: Row[]) {
  if (!inbox.one) return null;
  const [sources, categories, filed] = await Promise.all([ownSources(env), listCategories(env, inbox.id), categoriesOf(env, rows.map((r) => r.id))]);
  return { sources, filed, names: new Map(categories.map((c) => [c.id, c.name])) };
}
type Names = Awaited<ReturnType<typeof namesFor>>;

async function shape(env: Env, r: Row, inbox: InternalInbox, names: Names) {
  const source: InternalSource | undefined = names?.sources.get(r.source_id ?? "");
  const view = await viewRow(env, r, asSource(inbox, source, r.auth_via));
  const labels = names ? { source: source?.name ?? null, categories: (names.filed.get(r.id) ?? []).map((id) => names.names.get(id) ?? "").filter(Boolean) } : {};
  return { id: r.id, ...labels, received_at: new Date(r.created_at).toISOString(), subject: view.subject, reply_to: view.reply_to, read: r.read_at !== null, starred: !!r.starred, fields: Object.fromEntries(view.fields) };
}
const COLUMNS = `id, read_at, starred, source_id, created_at, ${SOURCE_COLUMNS.join(", ")}`;

readApi.get("/:slug/messages", async (c) => {
  const a = await authorize(c);
  if (a instanceof Response) return a;
  const q = c.req.query();
  const where = ["mapping_id = ?", "status = 'received'", "trashed_at IS NULL"];
  const args: unknown[] = [a.inbox.id];
  if (q.unread === "1" || q.unread === "true") where.push("read_at IS NULL");
  if (q.category) {
    // By name, as it reads in the dashboard, or by id.
    where.push("id IN (SELECT mc.message_id FROM message_categories mc JOIN categories c ON c.id = mc.category_id WHERE c.inbox_id = ? AND (c.id = ? OR lower(c.name) = lower(?)))");
    args.push(a.inbox.id, q.category, q.category);
  }
  if (q.before) {
    const [at, id] = q.before.split(":");
    if (!/^\d+$/.test(at ?? "") || !id) return fail(400, "validation", "Bad cursor.");
    where.push("(created_at < ? OR (created_at = ? AND id < ?))");
    args.push(Number(at), Number(at), id);
  }
  const limit = Math.min(100, Math.max(1, Number(q.limit ?? 50) || 50));
  const rows = (await a.env.DB.prepare(`SELECT ${COLUMNS} FROM messages WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...args, limit + 1).all<Row>()).results;
  const page = rows.slice(0, Math.min(limit, pageThatFits(rows)));
  const last = page[page.length - 1];
  const names = await namesFor(a.env, a.inbox, page);
  return done({ messages: await Promise.all(page.map((r) => shape(a.env, r, a.inbox, names))), next_before: rows.length > page.length && last ? `${last.created_at}:${last.id}` : null });
});

readApi.get("/:slug/messages/:id", async (c) => {
  const a = await authorize(c);
  if (a instanceof Response) return a;
  const r = await a.env.DB.prepare(`SELECT ${COLUMNS} FROM messages WHERE id = ? AND mapping_id = ? AND status = 'received' AND trashed_at IS NULL`).bind(c.req.param("id"), a.inbox.id).first<Row>();
  return r ? done({ message: await shape(a.env, r, a.inbox, await namesFor(a.env, a.inbox, [r])) }) : fail(404, "not_found", "Message not found.");
});

readApi.patch("/:slug/messages/:id", async (c) => {
  const a = await authorize(c);
  if (a instanceof Response) return a;
  const env = a.env;
  const why = env.TENANT && (await env.EXTENSION?.readOnly?.(env, env.TENANT));
  if (why) return fail(403, "read_only", why);
  const body = (await c.req.json().catch(() => null)) as { read?: unknown } | null;
  if (typeof body?.read !== "boolean") return fail(400, "validation", "Send {\"read\": true} or {\"read\": false}.");
  const res = await env.DB.prepare(`UPDATE messages SET read_at = ${body.read ? "COALESCE(read_at, ?)" : "NULL"} WHERE id = ? AND mapping_id = ? AND status = 'received' AND trashed_at IS NULL`)
    .bind(...(body.read ? [Date.now()] : []), c.req.param("id"), a.inbox.id)
    .run();
  return res.meta.changes ? done({}) : fail(404, "not_found", "Message not found.");
});

readApi.all("*", () => fail(405, "method_not_allowed", "Use GET, or PATCH to mark a message read."));
