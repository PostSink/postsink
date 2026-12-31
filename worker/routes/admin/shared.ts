// Helpers more than one part of the dashboard API uses.

import { notHeld } from "../../spam-status";
import { type Context } from "hono";
import type { Env } from "../../env";
import type { KeyScope } from "../../../shared/types";
import { hashVisitor, randomToken, sha256Hex, uuid } from "../../crypto";
import { edgeAllows, hit, limitKey } from "../../ratelimit";
import { ownedMessages, type InboxInput, type InternalInbox } from "../../inboxes";
import { forwardingProblem } from "../../forwarding";
import * as resend from "../../resend-api";
import type { Feature } from "../../extension";

export const DAY = 86400_000;

export function err(c: { json: (b: unknown, s: number) => Response }, status: number, code: string, message: string, field?: string) {
  return c.json({ ok: false, error: { code, message, field } }, status);
}

/** With accounts: refuses what the account's plan leaves out. */
export async function notIncluded(c: Context<{ Bindings: Env }>, feature: Feature): Promise<Response | null> {
  const why = c.env.TENANT === undefined ? null : await c.env.EXTENSION?.refusal?.(c.env, c.env.TENANT, feature);
  return why ? err(c, 403, "plan_limit", why) : null;
}

/**
 * Throttle password guesses: per visitor and instance-wide, in a bucket per route ("login", "recover", "password") so a
 * flood of guesses at one can't shut the others. With the optional AUTH_LIMITER binding, a burst from one visitor is turned
 * away at the edge before it costs any D1 writes.
 *
 * Only an attempt the visitor's own limit let through counts toward the instance-wide one. Otherwise one address could
 * keep guessing after its own limit, fill the shared count and lock the owner out from everywhere else.
 */
export const PER_VISITOR_ATTEMPTS = 10;
export const INSTANCE_ATTEMPTS = 100;

export async function tooManyAttempts(c: Context<{ Bindings: Env }>, bucket: string): Promise<Response | null> {
  const who = await hashVisitor(c.env, limitKey(c.req.header("CF-Connecting-IP") ?? "unknown"));
  const refuse = (retry: number, message: string) => c.json({ ok: false, error: { code: "too_many_attempts", message } }, 429, { "Retry-After": String(retry) });
  if (!(await edgeAllows(c.env.AUTH_LIMITER, `${bucket}:${who}`))) return refuse(60, "Too many attempts. Try again in a minute.");
  const perIp = await hit(c.env, `${bucket}:${who}`, 900, PER_VISITOR_ATTEMPTS);
  if (perIp.count > PER_VISITOR_ATTEMPTS) return refuse(perIp.resetIn, "Too many attempts. Try again in a few minutes.");
  const global = await hit(c.env, `${bucket}:all`, 900, INSTANCE_ATTEMPTS);
  if (global.count > INSTANCE_ATTEMPTS) return refuse(global.resetIn, "Too many attempts. Try again in a few minutes.");
  return null;
}

/** Tests of an email domain, an address or a relay a minute. */
export const TESTS_A_MINUTE = 6;

/** A test goes out to somewhere else at the press of a button and counts against no allowance, so tests are rationed. */
export async function tooManyTests(c: Context<{ Bindings: Env }>): Promise<Response | null> {
  const { count, resetIn } = await hit(c.env, `relaytest:${c.env.TENANT ?? "own"}`, 60, TESTS_A_MINUTE);
  return count > TESTS_A_MINUTE ? c.json({ ok: false, error: { code: "too_many_tests", message: "That's a lot of tests. Wait a minute, then try again." } }, 429, { "Retry-After": String(resetIn) }) : null;
}

/** D1 allows 100 bound values per query, so a long list of ids is handled in slices. */
export const slices = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / 90) }, (_, i) => ids.slice(i * 90, (i + 1) * 90));

/** Which of these messages are the user's (all of them without accounts). */
export async function ownMessageIds(env: Env, ids: string[]): Promise<string[]> {
  const mine = ownedMessages(env); // throws with accounts and no account signed in
  if (mine.args.length === 0) return ids;
  const out: string[] = [];
  for (const part of slices(ids)) {
    const rows = (await env.DB.prepare(`SELECT id FROM messages WHERE id IN (${part.map(() => "?").join(",")}) AND ${notHeld("messages")} AND ${mine.sql}`).bind(...part, ...mine.args).all<{ id: string }>()).results;
    out.push(...rows.map((r) => r.id));
  }
  return out;
}


export function resendFailure(c: Parameters<typeof err>[0], e: unknown) {
  if (e instanceof resend.ResendError) {
    if (e.status === 401 || e.status === 403 || e.resendName === "validation_error" && /api key/i.test(e.message)) return err(c, 400, "key_rejected", "Resend didn't accept this key. Copy it again in full, or create a new one.", "key");
    return err(c, 502, "resend_api", e.message);
  }
  return err(c, 500, "internal", e instanceof Error ? e.message : "Unexpected error");
}

export async function checkForwarding(c: Context<{ Bindings: Env }>, input: InboxInput, existing?: InternalInbox): Promise<Response | null> {
  try {
    const p = await forwardingProblem(c.env, input, existing);
    if (!p) return null;
    return c.json({ ok: false, error: { code: p.code, message: p.message, field: p.field }, ...(p.missing ? { missing: p.missing } : {}) }, 400);
  } catch (e) {
    return err(c, 500, "internal", e instanceof Error ? e.message : "Unexpected error");
  }
}

export async function createKey(env: Env, inboxId: string, name: string, scope: KeyScope = "send", sourceId: string | null = null): Promise<string> {
  const key = `cmfr_${randomToken(32)}`;
  await env.DB.prepare("INSERT INTO api_keys (id, mapping_id, name, scope, prefix, key_hash, created_at, source_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(uuid(), inboxId, name.slice(0, 60), scope, key.slice(0, 11), await sha256Hex(key), Date.now(), sourceId)
    .run();
  return key;
}
