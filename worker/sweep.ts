// The cron run that makes the retries that have come due. With a relay queue (relay-queue.ts) most retries arrive on the
// queue at their time instead, and this is what catches the rest: a queue send that failed, a Worker that died mid-send.

import type { Env } from "./env";
import { claimDue, giveUp, retryDue, type DueJob } from "./relays";
import { loadForRelay } from "./messages";
import { envFor, homeOf, isSharded, MAIN, shardNames } from "./shards";
import { MissingBodyError } from "./bodies";

/**
 * Each job costs a few of the queries an invocation is allowed (50 on Workers Free), so a run takes only a handful. An
 * extension with many accounts' retries to get through can ask for more.
 */
const perRun = (env: Env) => env.EXTENSION?.retriesPerRun ?? 5;

/** The tries one claimed job is due for, on behalf of whoever owns its inbox. Never throws. */
export async function retryJob(env: Env, job: DueJob): Promise<void> {
  try {
    const owner = await env.DB.prepare("SELECT mp.user_id FROM messages m JOIN mappings mp ON mp.id = m.mapping_id WHERE m.id = ?").bind(job.message_id).first<{ user_id: string }>();
    // With shards, a job is only made on the shard its account lives on now: a copy left behind by a move, or one made ahead of a
    // move, waits (its lease runs out and the shard it belongs to picks it up).
    if (owner && env.EXTENSION && isSharded(env)) {
      const home = await homeOf(env, owner.user_id);
      if (home.shard !== (env.SHARD ?? MAIN) || home.phase === "sealed") return;
    }
    const theirs = await envFor(env, owner?.user_id ?? "");
    const why = theirs.TENANT && (await theirs.EXTENSION?.readOnly?.(theirs, theirs.TENANT));
    if (why) return await giveUp(env, job, why);
    const message = owner && (await loadForRelay(theirs, job.message_id));
    if (!message) return await giveUp(env, job, "The message or its inbox is gone.");
    await retryDue(theirs, message, job);
  } catch (e) {
    if (e instanceof MissingBodyError) return await giveUp(env, job, e.message);
    console.error("retry failed", job.message_id, job.relay_id, e); // the lease runs out and it is picked up again
  }
}

export async function sweepRelays(env: Env, now = Date.now()): Promise<number> {
  // With shards the cron runs this once per shard (shards.ts, eachShard), so each takes its share of what one run may make.
  const jobs = await claimDue(env, Math.max(1, Math.floor(perRun(env) / shardNames(env).length)), now);
  await Promise.all(jobs.map((job) => retryJob(env, job)));
  return jobs.length;
}
