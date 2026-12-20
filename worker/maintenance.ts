import type { Env } from "./env";
import { purgeCounters } from "./ratelimit";
import { getDefaultRetention } from "./settings";
import { emptyTrash } from "./bodies";
import { resealStored } from "./secret-box";
import { purgeTrashed } from "./trashed";
import { eachShard, mainDb } from "./shards";

let lastCheck = 0;

/** Deletes records past their retention window. Safe to call often: it self-throttles to once per 12 h. */
export async function maybeRunMaintenance(env: Env): Promise<void> {
  const now = Date.now();
  if (now - lastCheck < 10 * 60_000) return;
  lastCheck = now;
  // Moves stored secrets over to MASTER_KEY, and seals Turnstile secrets from before they were encrypted (secret-box.ts).
  // Only rows that need it are read, so this costs a few empty queries once everything is done.
  // Each shard has its own rows to look at (shards.ts); without shards, eachShard runs this once, on the one database.
  await eachShard(env, (shard) => resealStored(shard).catch((e) => console.error("resealing stored secrets failed", e)));
  // The schedule is the deployment's, so it is kept in the main database.
  const db = mainDb(env);
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'last_maintenance'").first<{ value: string }>();
  if (row && now - Number(row.value) < 12 * 3600_000) return;
  // Claim the slot first so concurrent isolates don't all purge.
  await db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('last_maintenance', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(String(now), now).run();
  // With more still to delete, give the slot back: the next check carries on rather than waiting half a day.
  if (await retentionPurge(env)) await db.prepare("DELETE FROM settings WHERE key = 'last_maintenance'").run();
  await eachShard(env, emptyTrash); // (the cron does this too; this covers a deployment without one)
}

/** True if there is more still to delete (only an extension's clean-up works in steps). */
export async function retentionPurge(env: Env): Promise<boolean> {
  // What has been in Trash for 30 days goes first, whatever retention says.
  let moreTrash = false;
  if (env.EXTENSION) {
    await eachShard(env, async (shard) => void (moreTrash = (await purgeTrashed(shard)) || moreTrash));
    // The extension's clean-up runs once, from the main database, and reaches each shard itself (shards.ts, eachShard).
    const more = await env.EXTENSION.purge(env);
    await eachShard(env, purgeCounters);
    return more === true || moreTrash;
  }
  moreTrash = await purgeTrashed(env);
  const def = await getDefaultRetention(env);
  const now = Date.now();
  // Per-inbox overrides first, then the instance default for the rest (retention 0 = keep forever).
  await env.DB.prepare(
    "DELETE FROM messages WHERE mapping_id IN (SELECT id FROM mappings WHERE retention_days IS NOT NULL AND retention_days > 0) " +
      "AND created_at < ? - (SELECT retention_days FROM mappings WHERE id = messages.mapping_id) * 86400000",
  ).bind(now).run();
  if (def > 0) {
    await env.DB.prepare("DELETE FROM messages WHERE created_at < ? AND mapping_id IN (SELECT id FROM mappings WHERE retention_days IS NULL)")
      .bind(now - def * 86400_000).run();
  }
  await purgeCounters(env);
  return moreTrash;
}
