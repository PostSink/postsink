import { spamOf } from "./spam-status";
import type { Env } from "./env";
import { isEmail } from "./filters";

/** Moving messages into and out of Spam by hand. Neither direction sends anything anywhere. */

/** D1 allows 100 bound values per query, so a long selection is handled in slices. */
const slices = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / 90) }, (_, i) => ids.slice(i * 90, (i + 1) * 90));
const marks = (ids: string[]) => ids.map(() => "?").join(",");

/** Returns how many messages moved. */
export async function markSpam(env: Env, ids: string[]): Promise<number> {
  let moved = 0;
  for (const part of slices(ids)) {
    const res = await env.DB.prepare(
      `UPDATE messages SET status = 'filtered', archived_at = NULL, error_code = 'marked_spam', error_message = 'Marked as spam in the dashboard' WHERE status = 'received' AND id IN (${marks(part)}) RETURNING id`,
    ).bind(...part).all();
    moved += res.results.length; // not meta.changes, which counts what triggers write too
    // Nothing in Spam is relayed, now or if it comes back out.
    await env.DB.prepare(`UPDATE relay_jobs SET next_attempt_at = NULL, state = CASE state WHEN 'pending' THEN 'held' ELSE state END WHERE message_id IN (${marks(part)})`).bind(...part).run();
  }
  return moved;
}

/**
 * Puts messages that were wrongly caught back in the inbox. Failed signature checks stay: nobody knows who sent them.
 * (A rejected message stored before version 11 has no reply address on record, so it is worked out now.) Returns how many moved.
 */
export async function releaseSpam(env: Env, ids: string[]): Promise<number> {
  let moved = 0;
  for (const part of slices(ids)) {
    const rows = (await env.DB.prepare(
      `SELECT m.id, m.payload, mp.reply_to_field FROM messages m JOIN mappings mp ON mp.id = m.mapping_id
       WHERE ${spamOf("m")} AND COALESCE(m.error_code, '') <> 'invalid_signature' AND m.id IN (${marks(part)})`,
    ).bind(...part).all<{ id: string; payload: string; reply_to_field: string }>()).results;
    if (!rows.length) continue;
    await env.DB.batch(rows.map((r) =>
      env.DB.prepare("UPDATE messages SET status = 'received', error_code = NULL, error_message = NULL, reply_to = ? WHERE id = ?")
        .bind(replyAddress(r.payload, r.reply_to_field), r.id),
    ));
    moved += rows.length;
  }
  return moved;
}

function replyAddress(payload: string, field: string): string | null {
  if (!field) return null;
  try {
    const value = (JSON.parse(payload) as [string, string][]).find(([k]) => k.toLowerCase() === field.toLowerCase())?.[1].trim() ?? "";
    return isEmail(value) ? value : null;
  } catch {
    return null;
  }
}
