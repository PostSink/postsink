// Categories: labels on messages. A message can be in several or none, and deleting a category never deletes a message.

import type { Env } from "./env";
import { STAT_CAP, ownedMessages } from "./inboxes";
import { CATEGORY_COLORS, type Category, type CategoryColor } from "../shared/sources";
import { uuid } from "./crypto";

/** Beyond any use, so a runaway script can't fill the sidebar. */
export const MAX_CATEGORIES = 200;

interface CategoryRow { id: string; inbox_id: string; name: string; color: string; position: number; created_at: number; unread: number }

const colorOf = (c: string): CategoryColor => CATEGORY_COLORS.find((x) => x === c) ?? "gray";

export async function listCategories(env: Env, inboxId: string): Promise<Category[]> {
  const rows = (await env.DB.prepare(
    `SELECT c.*, (SELECT COUNT(*) FROM (SELECT 1 FROM message_categories mc INDEXED BY idx_message_categories_unread WHERE mc.category_id = c.id AND mc.unread = 1 LIMIT ${STAT_CAP})) AS unread
     FROM categories c WHERE c.inbox_id = ? ORDER BY c.position, c.created_at, c.rowid`,
  ).bind(inboxId).all<CategoryRow>()).results;
  return rows.map((r) => ({ id: r.id, name: r.name, color: colorOf(r.color), created_at: r.created_at, unread: r.unread }));
}

export async function categoryIds(env: Env, inboxId: string): Promise<Set<string>> {
  return new Set((await env.DB.prepare("SELECT id FROM categories WHERE inbox_id = ?").bind(inboxId).all<{ id: string }>()).results.map((r) => r.id));
}

/** What someone typed as a category's name, or why it can't be one. `not` is the category being renamed. */
export async function nameProblem(env: Env, inboxId: string, name: string, not = ""): Promise<string | null> {
  if (!name || name.length > 40) return "Give the category a name (up to 40 characters).";
  const same = await env.DB.prepare("SELECT 1 FROM categories WHERE inbox_id = ? AND lower(name) = lower(?) AND id <> ?").bind(inboxId, name, not).first();
  return same ? `There is already a category called “${name}”.` : null;
}

export async function createCategory(env: Env, inboxId: string, name: string, color?: unknown): Promise<string> {
  const id = uuid();
  const have = (await env.DB.prepare("SELECT color FROM categories WHERE inbox_id = ?").bind(inboxId).all<{ color: string }>()).results.map((r) => r.color);
  // Left to us, the first colour that is used least.
  const used = (c: string) => have.filter((x) => x === c).length;
  const picked = CATEGORY_COLORS.find((x) => x === color) ?? [...CATEGORY_COLORS].sort((a, b) => used(a) - used(b))[0];
  await env.DB.prepare("INSERT INTO categories (id, inbox_id, name, color, position, created_at) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM categories WHERE inbox_id = ?), ?)")
    .bind(id, inboxId, name, picked, inboxId, Date.now()).run();
  return id;
}

/** Files a message under categories as it is stored. One that was deleted meanwhile is left out. */
export function fileUnder(env: Env, messageId: string, at: number, inboxId: string, ids: string[]): D1PreparedStatement[] {
  if (!ids.length) return [];
  return [env.DB.prepare("INSERT OR IGNORE INTO message_categories (message_id, category_id, at) SELECT ?, id, ? FROM categories WHERE inbox_id = ? AND id IN (SELECT value FROM json_each(?))")
    .bind(messageId, at, inboxId, JSON.stringify(ids))];
}

/** Adds and removes categories on messages by hand. Both the messages and the categories are held to the account's own. */
export async function recategorize(env: Env, ids: string[], add: string[], remove: string[]): Promise<void> {
  const msgs = ownedMessages(env, "m.mapping_id");
  const cats = ownedMessages(env, "c.inbox_id");
  const [these, plus, minus] = [ids, add, remove].map((x) => JSON.stringify(x));
  const writes: D1PreparedStatement[] = [];
  if (remove.length) writes.push(env.DB.prepare(
    `DELETE FROM message_categories WHERE message_id IN (SELECT m.id FROM messages m WHERE m.id IN (SELECT value FROM json_each(?)) AND ${msgs.sql}) AND category_id IN (SELECT value FROM json_each(?))`,
  ).bind(these, ...msgs.args, minus));
  if (add.length) writes.push(env.DB.prepare(
    `INSERT OR IGNORE INTO message_categories (message_id, category_id, at)
     SELECT m.id, c.id, m.created_at FROM messages m JOIN categories c ON c.id IN (SELECT value FROM json_each(?)) AND ${cats.sql}
     WHERE m.id IN (SELECT value FROM json_each(?)) AND ${msgs.sql}`,
  ).bind(plus, ...cats.args, these, ...msgs.args));
  if (writes.length) await env.DB.batch(writes);
}

/** SQL for the ids of the categories message `m` is in, as JSON: `categoriesOf` as part of the query that reads the message. */
export const categoriesSql = (m: string) =>
  `(SELECT json_group_array(category_id) FROM (SELECT mc.category_id FROM message_categories mc JOIN categories c ON c.id = mc.category_id WHERE mc.message_id = ${m}.id ORDER BY c.position, c.created_at))`;

/** The categories each of these messages is in. */
export async function categoriesOf(env: Env, messageIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!messageIds.length) return out;
  const rows = (await env.DB.prepare(
    "SELECT mc.message_id, mc.category_id FROM message_categories mc JOIN categories c ON c.id = mc.category_id WHERE mc.message_id IN (SELECT value FROM json_each(?)) ORDER BY c.position, c.created_at",
  ).bind(JSON.stringify(messageIds)).all<{ message_id: string; category_id: string }>()).results;
  for (const r of rows) out.set(r.message_id, [...(out.get(r.message_id) ?? []), r.category_id]);
  return out;
}
