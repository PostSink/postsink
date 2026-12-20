// Relay retries on a Cloudflare queue (optional). Without one, the every-minute cron (sweep.ts) makes every retry, a
// handful a run, so one busy outage can hold up everyone's retries. With one, each retry is sent to the queue with a delay
// and comes back when it is due, as many at once as Cloudflare runs consumers.
//
// `relay_jobs` stays the record of what is due. The queue only says when to look: a note that arrives for a job that is no
// longer due (sent, retried by hand, moved to Spam, already taken by the cron) is dropped, and the cron still picks up any
// job whose note never came.

import type { Env } from "./env";
import { claimOne } from "./relays";
import { retryJob } from "./sweep";
import { homeOf, isSharded, readyShard, MAIN } from "./shards";

export interface RetryNote {
  message_id: string;
  relay_id: string;
  /** With accounts: whose message it is, so the note goes to the shard the account lives on (shards.ts). Older notes have none. */
  account?: string;
}

/** The longest delay a queue takes. */
const MAX_DELAY_S = 24 * 3600;
/** A note that comes back this much early still counts: delays are rounded to whole seconds. */
const EARLY_MS = 5_000;
/** After a consumer error, look again once the job's lease (relays.ts) has run out. */
const AGAIN_S = 150;

/** Puts the next try of one job on the queue, `inMs` from now. Does nothing without a queue; never throws. */
export async function queueRetry(env: Env, messageId: string, relayId: string, inMs: number): Promise<void> {
  if (!env.RELAY_QUEUE) return;
  try {
    const note: RetryNote = { message_id: messageId, relay_id: relayId, ...(env.TENANT !== undefined ? { account: env.TENANT } : {}) };
    await env.RELAY_QUEUE.send(note, { delaySeconds: Math.min(MAX_DELAY_S, Math.max(0, Math.ceil(inMs / 1000))) });
  } catch (e) {
    console.error("couldn't queue a retry; the cron will make it", messageId, relayId, e);
  }
}

const isNote = (v: unknown): v is RetryNote =>
  !!v && typeof v === "object" && typeof (v as RetryNote).message_id === "string" && typeof (v as RetryNote).relay_id === "string";

export interface QueuedMessage {
  readonly body: unknown;
  ack(): void;
  retry(opts?: { delaySeconds?: number }): void;
}

/** The queue's consumer: makes the tries that the notes in this batch are for. */
export async function takeRetries(batch: { readonly messages: readonly QueuedMessage[] }, env: Env, now = Date.now()): Promise<void> {
  await Promise.all(batch.messages.map(async (msg) => {
    if (!isNote(msg.body)) return msg.ack();
    try {
      // With shards: the account's shard. A note from before there were shards (or with none) is for main.
      let on = env;
      if (isSharded(env)) {
        const home = msg.body.account === undefined ? null : await homeOf(env, msg.body.account);
        if (home?.phase === "sealed") return msg.retry({ delaySeconds: 30 }); // being switched over: look again shortly
        on = await readyShard(env, home?.shard ?? MAIN);
      }
      const job = await claimOne(on, msg.body.message_id, msg.body.relay_id, now, EARLY_MS);
      if (job) await retryJob(on, job);
      msg.ack();
    } catch (e) {
      console.error("queued retry failed", e);
      msg.retry({ delaySeconds: AGAIN_S });
    }
  }));
}
