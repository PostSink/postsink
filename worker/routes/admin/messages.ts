// Messages: listing, reading, changing, exporting and relaying them again.

import { notHeld, spamOf } from "../../spam-status";
import { deliveryLogs } from "../../delivery-log";
import { Hono } from "hono";
import type { Env } from "../../env";
import type { MessageRecord } from "../../../shared/types";
import { ownedBy, ownedMessages, rowToInbox, type InboxRow, type InternalInbox } from "../../inboxes";
import { markSpam, releaseSpam } from "../../spam";
import { emptyOwnTrash, setTrashed } from "../../trashed";
import { EMAIL_RELAY, availableRelays, canForward, originalFor, retryByHand } from "../../relays";
import { loadForRelay } from "../../messages";
import { asSource, ownSources } from "../../sources";
import { categoriesOf, categoriesSql, categoryIds, listCategories, recategorize } from "../../categories";
import { similarTo } from "../../similar";
import { getOne } from "../../one";
import { MissingBodyError } from "../../bodies";
import { emailStateSql, jobsSql, withJobs, type Job } from "../../relay-state";
import { parseHeaders } from "../../stored";
import { pageThatFits, storedPreview, viewRow, SOURCE_COLUMNS, type SourceRow } from "../../view";
import { previewOf } from "../../storage";
import { err, notIncluded, slices, ownMessageIds } from "./shared";

export const messages = new Hono<{ Bindings: Env }>();

type MessageRow = SourceRow & {
  id: string; inbox_id: string; read_at: number | null; starred: number; archived_at: number | null; trashed_at: number | null;
  error_message: string | null; forward_status: MessageRecord["forward_status"]; forward_to: string; forward_error_code: string | null; forward_error_message: string | null;
  forward_held: number; deliveries: string; jobs: string; filed: string;
  email_id: string | null; visitor_hash: string | null; country: string | null; origin: string | null; user_agent: string | null;
  duration_ms: number | null; source_id: string | null; created_at: number; inbox_name?: string; inbox_slug?: string; inbox_kind?: MessageRecord["inbox_kind"];
};

const MESSAGE_COLUMNS =
  "m.id, m.mapping_id AS inbox_id, m.status, m.is_test, m.read_at, m.starred, m.archived_at, m.trashed_at, m.error_code, m.error_message, m.subject, m.reply_to, m.payload, " +
  "m.headers, m.body, m.body_gz, m.body_key, m.body_size, m.forward_status, m.forward_to, m.forward_error_code, m.forward_error_message, m.forward_held, m.deliveries, m.email_id, m.visitor_hash, m.country, m.origin, m.user_agent, " +
  "m.auth_via, m.content_type, m.event, m.duration_ms, m.source_id, m.created_at, mp.name AS inbox_name, mp.slug AS inbox_slug, mp.kind AS inbox_kind, " +
  `${jobsSql("m")} AS jobs, ${categoriesSql("m")} AS filed`;
const MESSAGE_FROM = "FROM messages m JOIN mappings mp ON mp.id = m.mapping_id";

/** Every inbox by id, for reading messages (which needs each one's own settings). */
async function allInboxes(env: Env): Promise<Map<string, InternalInbox>> {
  const mine = ownedBy(env);
  const rows = (await env.DB.prepare(`SELECT * FROM mappings WHERE ${mine.sql}`).bind(...mine.args).all<InboxRow>()).results;
  return new Map(rows.map((r) => [r.id, rowToInbox(r)]));
}

/** What messages are shown with, whichever they are, so it is read at the same time as them: a trip to D1 costs more than the query does. */
async function surroundings(env: Env) {
  const [inboxes, sources] = await Promise.all([allInboxes(env), ownSources(env)]);
  return { inboxes, sources };
}

/** Stored rows as the messages the API shows. `preview` shortens long fields (lists). */
async function toRecords(env: Env, rows: MessageRow[], { inboxes, sources }: Awaited<ReturnType<typeof surroundings>>, opts: { preview?: boolean; headers?: boolean } = {}): Promise<MessageRecord[]> {
  const parse = <T>(s: string, fallback: T): T => { try { return JSON.parse(s) as T; } catch { return fallback; } };
  // An inbox made or deleted between the two queries: its messages are on the next page load.
  return Promise.all(rows.filter((r) => inboxes.has(r.inbox_id)).map(async (r) => {
    const { jobs, filed, read_at, archived_at, trashed_at, headers, body: _body, body_gz: _gz, body_key: _key, body_size: _size, payload_gz: _packed, ...rest } = r;
    void _body; void _gz; void _key; void _size; void _packed;
    const source = sources.get(r.source_id ?? "");
    const inbox = asSource(inboxes.get(r.inbox_id)!, source, r.auth_via);
    const view = (opts.preview ? storedPreview(r) : null) ?? (await viewRow(env, r, inbox));
    return {
      ...rest,
      inbox_name: inbox.name, inbox_kind: inbox.kind, source_type: source?.type ?? null, categories: parse<string[]>(filed, []),
      ...(opts.headers ? { headers: parseHeaders(headers) } : {}),
      subject: view.subject, reply_to: view.reply_to, content_type: view.content_type, event: view.event,
      payload: opts.preview ? previewOf(view.fields) : view.fields,
      archived: archived_at !== null, trashed: trashed_at !== null, trashed_at, is_test: !!r.is_test, read: read_at !== null, starred: !!r.starred,
      ...withJobs({ forward_status: r.forward_status, forward_to: parse<string[]>(r.forward_to, []), forward_held: !!r.forward_held, forward_error_code: r.forward_error_code, forward_error_message: r.forward_error_message, deliveries: parse<MessageRecord["deliveries"]>(r.deliveries, []) }, parse<Job[]>(jobs, [])),
    };
  }));
}

/**
 * Search looks through the stored requests (compressed ones, over 16 KB, aren't searchable). A body holds the text as it
 * was sent, so the term is also looked for the way JSON and form encoding would have written it.
 */
function searchClause(term: string, m = "m"): { sql: string; args: string[] } {
  const forms = [...new Set([term, JSON.stringify(term).slice(1, -1), new URLSearchParams({ q: term }).toString().slice(2)])];
  const has = (column: string) => `instr(lower(${column}), lower(?)) > 0`;
  return {
    sql: `(${has(`${m}.payload`)} OR ${has(`${m}.subject`)} OR (${m}.body_gz = 0 AND typeof(${m}.body) = 'text' AND (${forms.map(() => has(`${m}.body`)).join(" OR ")})))`,
    args: [term, term, ...forms],
  };
}

/**
 * The index each folder is read through, and what the folder holds. Each index starts with the inbox, so a list reads one
 * account's messages and stops once it has a page: without `INDEXED BY`, SQLite may prefer an index shared by every
 * account. A partial index's own condition is repeated word for word, which is how SQLite knows it may use it.
 */
function folderOf(folder: string, unread: boolean): { index: string; where: (m: string) => string[] } {
  const live = (m: string) => `${m}.trashed_at IS NULL`;
  const received = (m: string) => [`${m}.status = 'received'`, live(m)];
  const read = (m: string) => (unread ? [`${m}.read_at IS NULL`] : []);
  switch (folder) {
    case "spam": return { index: "idx_messages_spam", where: (m) => [spamOf(m), live(m), ...read(m)] };
    case "starred": return { index: "idx_messages_starred", where: (m) => [...received(m), `${m}.starred = 1`, ...read(m)] };
    case "failed": return { index: "idx_messages_failed", where: (m) => [...received(m), `${m}.relay_failed = 1`, ...read(m)] };
    case "archived": return { index: "idx_messages_archived", where: (m) => [...received(m), `${m}.archived_at IS NOT NULL`, ...read(m)] };
    case "all": return { index: "idx_messages_mapping_created", where: (m) => [...received(m), ...read(m)] };
    // Spam and accepted messages alike, whatever was done to them before they were deleted.
    case "trash": return { index: "idx_messages_trash", where: (m) => [`${m}.trashed_at IS NOT NULL`, ...read(m)] };
    default: return unread
      ? { index: "idx_messages_unread_inbox", where: (m) => [`${m}.read_at IS NULL`, `${m}.status = 'received'`, `${m}.archived_at IS NULL`, live(m)] }
      : { index: "idx_messages_mapping_created", where: (m) => [...received(m), `${m}.archived_at IS NULL`] };
  }
}

/**
 * Folders: `inbox` (accepted and not archived, default), `archived`, `all` (both), `starred`, `spam` (filtered + honeypot),
 * `failed` (a relay is failing), `trash` (deleted, kept 30 days). Anything in Trash is in no other folder. Optionally limited to one inbox, source or category.
 *
 * A page is the newest `limit` messages across the account's inboxes. None of them can be older than the newest
 * `limit + 1` of any one inbox, so that inbox's (limit + 1)th newest is a floor: each inbox is read down to the floor and no
 * further, however many messages it holds.
 */
messages.get("/messages", async (c) => {
  const q = c.req.query();
  const { index: folderIndex, where } = folderOf(q.folder ?? "inbox", q.unread === "1");
  // One source's posts have an index too, for the lists that would otherwise walk the whole inbox looking for them.
  const index = q.source && folderIndex === "idx_messages_mapping_created" ? "idx_messages_source" : folderIndex;
  const limit = Math.min(100, Math.max(1, Number(q.limit ?? 25) || 25));
  const term = q.search || null;
  const before = q.before ? Number(q.before) : null;
  /** What a message must be, for alias `m` of `messages`: the folder, the search, the page. */
  const matching = (m: string) => {
    const sql = where(m);
    const args: unknown[] = [];
    if (term) { const search = searchClause(term, m); sql.push(search.sql); args.push(...search.args); }
    if (q.source) { sql.push(`${m}.source_id = ?`); args.push(q.source); }
    if (before !== null) { sql.push(`${m}.created_at < ?`); args.push(before); }
    return { sql: sql.join(" AND "), args };
  };
  /** Which inboxes, for alias `mp` of `mappings`. */
  const inboxes = (mp: string) => {
    const mine = ownedBy(c.env, `${mp}.user_id`);
    return q.inbox ? { sql: `${mine.sql} AND ${mp}.id = ?`, args: [...mine.args, q.inbox] } : mine;
  };
  const answer = async (query: D1PreparedStatement) => {
    const [{ results: rows }, around] = await Promise.all([query.all<MessageRow>(), surroundings(c.env)]);
    // A row with a preview is listed from it, so its body in the bucket costs this page nothing.
    const kept = rows.slice(0, Math.min(limit, pageThatFits(rows.map((r) => (storedPreview(r) ? { body: r.payload, body_gz: 0 } : r)))));
    const page = await toRecords(c.env, kept, around, { preview: true });
    return c.json({ ok: true, messages: page, next_before: rows.length > kept.length ? kept[kept.length - 1].created_at : null });
  };
  if (q.category) {
    // Read through the category's own index, newest first, so it costs what the category holds and not what the inbox does.
    const [mine, these] = [inboxes("mp"), matching("m")];
    const page = before === null ? { sql: "", args: [] } : { sql: " AND mc.at < ?", args: [before] };
    // Its unread posts have an index of their own (schema.ts, version 27).
    const unread = folderIndex === "idx_messages_unread_inbox";
    return answer(c.env.DB.prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM message_categories mc INDEXED BY ${unread ? "idx_message_categories_unread" : "idx_message_categories_list"} CROSS JOIN messages m ON m.id = mc.message_id CROSS JOIN mappings mp ON mp.id = m.mapping_id
       WHERE mc.category_id = ?${unread ? " AND mc.unread = 1" : ""}${page.sql} AND ${mine.sql} AND ${these.sql} ORDER BY mc.at DESC LIMIT ?`,
    ).bind(q.category, ...page.args, ...mine.args, ...these.args, limit + 1));
  }
  const [outer, inner, floorOf, floorIn] = [matching("m"), inboxes("mp"), matching("x"), inboxes("p")];
  const floor = `(SELECT MAX(c) FROM (SELECT (SELECT x.created_at FROM messages x INDEXED BY ${index} WHERE x.mapping_id = p.id AND ${floorOf.sql} ORDER BY x.created_at DESC LIMIT 1 OFFSET ?) AS c FROM mappings p WHERE ${floorIn.sql}))`;
  const sql = `SELECT ${MESSAGE_COLUMNS} FROM mappings mp CROSS JOIN messages m INDEXED BY ${index}
    WHERE m.mapping_id = mp.id AND ${inner.sql} AND ${outer.sql} AND m.created_at >= COALESCE(${floor}, 0)
    ORDER BY m.created_at DESC LIMIT ?`;
  return answer(c.env.DB.prepare(sql).bind(...inner.args, ...outer.args, ...floorOf.args, limit, ...floorIn.args, limit + 1));
});

messages.get("/messages/:id", async (c) => {
  const mine = ownedBy(c.env, "mp.user_id");
  const id = c.req.param("id");
  // All asked at once. The log is only looked at once the message has turned out to be the account's own.
  const [r, around, log] = await Promise.all([
    c.env.DB.prepare(`SELECT ${MESSAGE_COLUMNS}, m.payload_gz ${MESSAGE_FROM} WHERE m.id = ? AND ${notHeld("m")} AND ${mine.sql}`).bind(id, ...mine.args).first<MessageRow>(),
    surroundings(c.env), deliveryLogs(c.env, id),
  ]);
  const [message] = r ? await toRecords(c.env, [r], around, { headers: true }) : [];
  return message ? c.json({ ok: true, message, delivery_log: log }) : err(c, 404, "not_found", "Message not found");
});

/** Mark read/unread, star/unstar, archive, or move into and out of Spam. */
messages.patch("/messages/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => null)) as { read?: unknown; starred?: unknown; spam?: unknown; archived?: unknown; trashed?: unknown } | null;
  const sets: string[] = [];
  const args: unknown[] = [];
  if (body?.read !== undefined) {
    if (typeof body.read !== "boolean") return err(c, 400, "validation", "read must be true or false", "read");
    sets.push(body.read ? "read_at = COALESCE(read_at, ?)" : "read_at = NULL");
    if (body.read) args.push(Date.now());
  }
  if (body?.starred !== undefined) {
    if (typeof body.starred !== "boolean") return err(c, 400, "validation", "starred must be true or false", "starred");
    sets.push("starred = ?");
    args.push(body.starred ? 1 : 0);
  }
  if (body?.archived !== undefined) {
    if (typeof body.archived !== "boolean") return err(c, 400, "validation", "archived must be true or false", "archived");
    sets.push(body.archived ? "archived_at = COALESCE(archived_at, ?)" : "archived_at = NULL");
    if (body.archived) args.push(Date.now());
  }
  if (body?.spam !== undefined && typeof body.spam !== "boolean") return err(c, 400, "validation", "spam must be true or false", "spam");
  if (body?.trashed !== undefined && typeof body.trashed !== "boolean") return err(c, 400, "validation", "trashed must be true or false", "trashed");
  if (sets.length === 0 && body?.spam === undefined && body?.trashed === undefined) return err(c, 400, "nothing_to_save", "Nothing to change.");
  // Each write here carries its own owner clause as well as the route's check in ../admin.ts: a second lock on the same door.
  const mine = ownedMessages(c.env);
  const row = await c.env.DB.prepare(`SELECT status, error_code FROM messages WHERE id = ? AND ${notHeld("messages")} AND ${mine.sql}`).bind(id, ...mine.args).first<{ status: string; error_code: string | null }>();
  if (!row) return err(c, 404, "not_found", "Message not found");
  if (body?.spam === false && row.error_code === "invalid_signature") {
    return err(c, 400, "not_rescuable", "This request failed its signature check, so its content can't be trusted. It stays in Spam.", "spam");
  }
  if (sets.length) await c.env.DB.prepare(`UPDATE messages SET ${sets.join(", ")} WHERE id = ? AND ${mine.sql}`).bind(...args, id, ...mine.args).run();
  if (body?.trashed !== undefined) await setTrashed(c.env, [id], body.trashed);
  if (body?.spam === true) await markSpam(c.env, [id]);
  if (body?.spam === false) await releaseSpam(c.env, [id]);
  return c.json({ ok: true });
});

/** Bulk actions on a selection from the list. At most 200 at a time; spam rows can only be deleted or released. */
messages.post("/messages/bulk", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { ids?: unknown; action?: unknown } | null;
  const asked = Array.isArray(body?.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === "string"))] : [];
  if (asked.length === 0 || asked.length > 200) return err(c, 400, "validation", "Select between 1 and 200 messages.", "ids");
  const ids = await ownMessageIds(c.env, asked);
  const now = Date.now();
  const mine = ownedMessages(c.env);
  /** `UPDATE … WHERE … id IN (these)`, a slice at a time, still limited to the account's own messages. */
  const each = async (sql: (marks: string) => string, ...first: unknown[]) => {
    for (const part of slices(ids)) await c.env.DB.prepare(`${sql(part.map(() => "?").join(","))} AND ${mine.sql}`).bind(...first, ...part, ...mine.args).run();
  };
  switch (body?.action) {
    case "read": await each((m) => `UPDATE messages SET read_at = COALESCE(read_at, ?) WHERE status = 'received' AND id IN (${m})`, now); break;
    case "unread": await each((m) => `UPDATE messages SET read_at = NULL WHERE status = 'received' AND id IN (${m})`); break;
    case "star": await each((m) => `UPDATE messages SET starred = 1 WHERE status = 'received' AND id IN (${m})`); break;
    case "archive": await each((m) => `UPDATE messages SET archived_at = COALESCE(archived_at, ?) WHERE status = 'received' AND id IN (${m})`, now); break;
    case "unarchive": await each((m) => `UPDATE messages SET archived_at = NULL WHERE id IN (${m})`); break;
    case "trash": await setTrashed(c.env, ids, true, now); break;
    case "restore": await setTrashed(c.env, ids, false); break;
    case "delete": await each((m) => `DELETE FROM messages WHERE id IN (${m})`); break;
    // These answer with how many actually moved: failed signature checks can't be released.
    case "spam": return c.json({ ok: true, count: await markSpam(c.env, ids) });
    case "not_spam": return c.json({ ok: true, count: await releaseSpam(c.env, ids) });
    default: return err(c, 400, "validation", "action must be read, unread, star, archive, unarchive, trash, restore, delete, spam or not_spam.", "action");
  }
  return c.json({ ok: true, count: ids.length });
});

/** Puts messages in categories, or takes them out, by hand. */
messages.post("/messages/bulk/categories", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { ids?: unknown; add?: unknown; remove?: unknown } | null;
  const strings = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string"))] : []);
  const [ids, add, remove] = [strings(body?.ids), strings(body?.add), strings(body?.remove)];
  if (!ids.length || ids.length > 200) return err(c, 400, "validation", "Select between 1 and 200 messages.", "ids");
  const inbox = await getOne(c.env);
  const have = inbox ? await categoryIds(c.env, inbox.id) : new Set<string>();
  if (!add.length && !remove.length) return err(c, 400, "nothing_to_save", "Nothing to change.");
  if (add.some((id) => !have.has(id))) return err(c, 404, "not_found", "That category isn't there any more.");
  await recategorize(c.env, ids, add, remove);
  return c.json({ ok: true });
});

/** What the chosen messages have in common, to make a category rule from. */
messages.post("/messages/bulk/similar", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null;
  const asked = Array.isArray(body?.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === "string"))].slice(0, 25) : [];
  if (!asked.length) return err(c, 400, "validation", "Select at least one message.", "ids");
  const inbox = await getOne(c.env);
  return c.json({ ok: true, ...(inbox ? await similarTo(c.env, inbox, await ownMessageIds(c.env, asked)) : { traits: [], others: [] }) });
});

/**
 * Raw pages for exporting. The Worker only pages through rows; the dashboard turns them into CSV or JSON in the browser, so
 * a big export costs no CPU here (Workers Free allows 10 ms) and the column list (every field name ever seen) falls out of the
 * data. `before` is the opaque cursor from the previous page.
 */
messages.get("/export", async (c) => {
  const refused = await notIncluded(c, "export");
  if (refused) return refused;
  const q = c.req.query();
  const mine = ownedMessages(c.env, "m.mapping_id");
  const where: string[] = [mine.sql, "m.trashed_at IS NULL"];
  const args: unknown[] = [...mine.args];
  const folder = q.folder ?? "inbox";
  if (folder === "inbox") where.push("m.status = 'received'");
  else if (folder === "spam") where.push(spamOf("m"));
  else if (folder === "all") where.push(notHeld("m"));
  else return err(c, 400, "validation", "folder must be inbox, spam or all.", "folder");
  if (q.inbox) { where.push("m.mapping_id = ?"); args.push(q.inbox); }
  if (q.category) { where.push("m.id IN (SELECT message_id FROM message_categories WHERE category_id = ?)"); args.push(q.category); }
  let total: number | undefined;
  if (!q.before) {
    total = (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM messages m WHERE ${where.join(" AND ")}`).bind(...args).first<{ n: number }>())?.n ?? 0;
  } else {
    const [at, id] = q.before.split(":");
    if (!/^\d+$/.test(at ?? "") || !id) return err(c, 400, "validation", "Bad cursor.", "before");
    where.push("(m.created_at < ? OR (m.created_at = ? AND m.id < ?))");
    args.push(Number(at), Number(at), id);
  }
  const limit = Math.min(1000, Math.max(1, Number(q.limit ?? 500) || 500));
  type ExportSource = SourceRow & { id: string; inbox_id: string; inbox_name: string; source_id: string | null; read_at: number | null; starred: number; forward_status: string | null; country: string | null; origin: string | null; created_at: number };
  const rows = (await c.env.DB.prepare(
    `SELECT m.id, m.mapping_id AS inbox_id, mp.name AS inbox_name, m.source_id, m.read_at, m.starred, ${emailStateSql("m")} AS forward_status, m.country, m.origin, m.created_at,
       ${SOURCE_COLUMNS.map((col) => `m.${col}`).join(", ")}
     FROM messages m JOIN mappings mp ON mp.id = m.mapping_id WHERE ${where.join(" AND ")}
     ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
  ).bind(...args, limit + 1).all<ExportSource>()).results;
  // Old long messages are handed over still compressed, so only stored requests count against the page's size.
  const page = rows.slice(0, Math.min(limit, pageThatFits(rows.map((r) => ({ body: r.body, body_gz: r.body_gz, body_key: r.body_key, body_size: r.body_size })), 1024 * 1024, 40)));
  const [inboxes, sources, filed, named] = await Promise.all([allInboxes(c.env), ownSources(c.env), categoriesOf(c.env, page.map((r) => r.id)), getOne(c.env).then((one) => (one ? listCategories(c.env, one.id) : []))]);
  const names = new Map(named.map((x) => [x.id, x.name]));
  const out = await Promise.all(page.map(async (r) => {
    const inbox = asSource(inboxes.get(r.inbox_id)!, sources.get(r.source_id ?? ""), r.auth_via);
    const view = r.body === null && !r.body_key ? null : await viewRow(c.env, r, inbox);
    return {
      id: r.id, inbox_name: inbox.name, categories: (filed.get(r.id) ?? []).map((id) => names.get(id) ?? "").filter(Boolean), status: r.status, read_at: r.read_at, starred: r.starred,
      subject: view?.subject ?? r.subject, reply_to: view ? view.reply_to : r.reply_to,
      payload: view ? JSON.stringify(view.fields) : r.payload, payload_gz: view ? null : (r.payload_gz ?? null),
      forward_status: r.forward_status, country: r.country, origin: r.origin, created_at: r.created_at,
    };
  }));
  const last = page[page.length - 1];
  return c.json({ ok: true, total, rows: out, next_before: rows.length > page.length && last ? `${last.created_at}:${last.id}` : null });
});

/** "Mark all as read", for everything, one inbox or one category. */
messages.post("/messages/read-all", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { inbox?: unknown; category?: unknown } | null;
  const inbox = typeof body?.inbox === "string" && body.inbox ? body.inbox : null;
  const category = typeof body?.category === "string" && body.category ? body.category : null;
  const mine = ownedMessages(c.env);
  await c.env.DB.prepare(`UPDATE messages SET read_at = ? WHERE read_at IS NULL AND status = 'received' AND trashed_at IS NULL AND ${mine.sql}${inbox ? " AND mapping_id = ?" : ""}${category ? " AND id IN (SELECT message_id FROM message_categories WHERE category_id = ?)" : ""}`)
    .bind(...[Date.now(), ...mine.args, ...(inbox ? [inbox] : []), ...(category ? [category] : [])])
    .run();
  return c.json({ ok: true });
});

/** Deletes everything in Trash for good, for all inboxes or one. */
messages.post("/messages/empty-trash", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { inbox?: unknown } | null;
  const inbox = typeof body?.inbox === "string" && body.inbox ? body.inbox : undefined;
  return c.json({ ok: true, count: await emptyOwnTrash(c.env, inbox) });
});

messages.delete("/messages/:id", async (c) => {
  const mine = ownedMessages(c.env);
  await c.env.DB.prepare(`DELETE FROM messages WHERE id = ? AND ${notHeld("messages")} AND ${mine.sql}`).bind(c.req.param("id"), ...mine.args).run();
  return c.json({ ok: true });
});

/** Who a message's email didn't reach, if it is failing: sending it again goes to them. */
async function failedEmail(env: Env, messageId: string): Promise<string | undefined> {
  const job = await env.DB.prepare("SELECT name FROM relay_jobs WHERE message_id = ? AND relay_id = 'email' AND state = 'failed'").bind(messageId).first<{ name: string }>();
  return job?.name;
}

/** Sends a stored message by email (again, or for the first time). Ends any automatic retries still scheduled. */
messages.post("/messages/:id/forward", async (c) => {
  const m = await loadForRelay(c.env, c.req.param("id")).catch((e: Error) => e);
  if (m instanceof Error) return err(c, 502, "body_unavailable", m instanceof MissingBodyError ? m.message : "The message couldn't be fetched from R2. Try again.");
  if (!m) return err(c, 404, "not_found", "Message not found");
  if (m.trashed) return err(c, 400, "not_forwardable", "This message is in Trash. Restore it to relay it.");
  if (m.status !== "received") return err(c, 400, "not_forwardable", "Only messages in the inbox can be relayed, not spam.");
  if (!canForward(c.env, m.inbox)) return err(c, 400, "forwarding_off", "The email relay isn't set up for this category. Turn it on in the category's Relays tab.");
  const email = (await availableRelays(c.env, m.inbox, await failedEmail(c.env, m.id))).filter((p) => p.relay_id === EMAIL_RELAY);
  const [out] = await retryByHand(c.env, m, email, new URL(c.req.url).origin);
  if (!out.success) return c.json({ ok: false, error: { code: out.error_code ?? "relay_failed", message: out.error ?? "Couldn't send the message." } }, 502);
  return c.json({ ok: true, forward_to: email[0].to });
});

/**
 * Retries a stored message by hand, whatever the relays' conditions say. With `target_id`, to that one relay (`email`,
 * or a destination, even if switched off); without, to every enabled webhook. Answers with what each one said.
 */
messages.post("/messages/:id/replay", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { target_id?: unknown } | null;
  const target = typeof body?.target_id === "string" ? body.target_id : "";
  const m = await loadForRelay(c.env, c.req.param("id")).catch((e: Error) => e);
  if (m instanceof Error) return err(c, 502, "body_unavailable", m instanceof MissingBodyError ? m.message : "The message couldn't be fetched from R2. Try again.");
  if (!m) return err(c, 404, "not_found", "Message not found");
  if (m.trashed) return err(c, 400, "not_forwardable", "This message is in Trash. Restore it to relay it.");
  if (m.status !== "received") return err(c, 400, "not_forwardable", "Only messages in the inbox can be relayed, not spam.");
  const relays = (await availableRelays(c.env, m.inbox, await failedEmail(c.env, m.id))).filter((p) => (target ? p.relay_id === target : !p.held && p.type === "webhook"));
  if (!relays.length) {
    return target ? err(c, 404, "not_found", "Relay not found") : err(c, 400, "no_targets", "This category has no webhook relay switched on. Add one in the category's Relay tab.");
  }
  const refused = relays.some((p) => p.type === "webhook") ? await notIncluded(c, "replay") : null;
  if (refused) return refused;
  const results = await retryByHand(c.env, m, relays, new URL(c.req.url).origin);
  return c.json({
    ok: true,
    rebuilt: originalFor(m).rebuilt,
    results: results.map((r) => ({ target_id: r.relay_id, type: r.type, name: r.name, success: r.success, status_code: r.status_code, response_snippet: r.response_snippet, error: r.error })),
  });
});
