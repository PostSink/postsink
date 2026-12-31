// The account's one inbox. It is made by itself the first time it is asked for, with an address and nothing that may post to it yet.

import type { Env } from "./env";
import { DEFAULT_SUBJECT, forgetMissing, getInboxById, ownedBy, rowToInbox, type InboxRow, type InternalInbox } from "./inboxes";
import { claimAddress, claimNewAddress, releaseAddress } from "./shards";
import { newShortAddress } from "./address";
import { uuid } from "./crypto";
import { setSpamTrap } from "./rules";
import { startTourOnce } from "./tour";

/** The hidden field a website's form may have. Only websites' posts are looked at for it. */
const TRAP = "website";

/**
 * A short address (address.ts) no inbox has: not on this database, and, with shards, taken in the map before the inbox is
 * written, as the long address is. With 60 random bits a second try is all but never needed; the loop is there so it is never wrong.
 */
export async function freshShort(env: Env): Promise<string> {
  for (let tries = 0; ; tries++) {
    const short = newShortAddress();
    const here = await env.DB.prepare("SELECT 1 FROM mappings WHERE short = ?1 OR slug = ?1").bind(short).first();
    if (!here && (await claimNewAddress(env, short))) return short;
    if (tries >= 5) throw new Error("Couldn't find a free short address.");
  }
}

export async function getOne(env: Env): Promise<InternalInbox | null> {
  const mine = ownedBy(env);
  const row = await env.DB.prepare(`SELECT * FROM mappings WHERE one = 1 AND ${mine.sql} LIMIT 1`).bind(...mine.args).first<InboxRow>();
  return row ? rowToInbox(row) : null;
}

export async function ensureOne(env: Env): Promise<InternalInbox> {
  const have = await getOne(env);
  if (have) return have;
  const [id, slug, now] = [uuid(), crypto.randomUUID(), Date.now()];
  await claimAddress(env, slug);
  const short = await freshShort(env);
  // receiver_email / sender_domain / verified_at / mode are columns from older inboxes that can't be left empty; see schema.ts.
  const made = await env.DB.prepare(
    `INSERT OR IGNORE INTO mappings (id, slug, short, name, mode, kind, sender_email, sender_domain, receiver_email, subject_template, reply_to_field, honeypot_field,
       rate_limit_max, rate_limit_window, daily_limit, verified_at, created_at, updated_at, user_id, one)
     VALUES (?, ?, ?, 'Inbox', 'server', 'generic', '', '', '', ?, 'email', ?, 60, 60, 0, 0, ?, ?, ?, 1)`,
  ).bind(id, slug, short, DEFAULT_SUBJECT, TRAP, now, now, env.TENANT ?? "").run();
  if (!made.meta.changes) {
    // Two tabs asked at once and the other one made it.
    await releaseAddress(env, slug);
    await releaseAddress(env, short);
    return (await getOne(env))!;
  }
  forgetMissing(env, slug);
  forgetMissing(env, short);
  await setSpamTrap(env, id, TRAP, true);
  await startTourOnce(env);
  return (await getInboxById(env, id))!;
}
