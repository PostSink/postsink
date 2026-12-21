// Relaying a stored message on: by email, to a webhook, or to a chat / push service. Each message has one job per relay
// (`relay_jobs`) and every attempt is written to `delivery_logs`.
//
// A failed relay is tried again three times: at once, five minutes later, and thirty minutes after that. Then it waits for
// someone to retry it by hand, and retrying by hand at any point ends the automatic tries.

import type { Env } from "./env";
import type { DestinationType } from "../shared/types";
import type { InternalInbox } from "./inboxes";
import { deliverRow, noticeFrom, type DestinationRow, type Original } from "./destinations";
import { composeSubmission, describeError, sendMail, ERROR_HINTS, type Submission } from "./mail";
import { matchesRules, storedRules } from "./match";
import { logDelivery } from "./delivery-log";
import { toData } from "../shared/message-view";
import type { Received } from "./stored";
import type { View } from "./view";
import type { Rule } from "../shared/rules";
import { emailRecipients, emailTargets } from "../shared/targets";
import type { Happened } from "./extension";
import { queueRetry } from "./relay-queue";
import { notifyBrowsers } from "./push";

export const EMAIL_RELAY = "email";
/** The wait before the next automatic try, by how many have been made. Nothing after the fourth. */
export const RETRY_AFTER_MS: Record<number, number> = { 1: 0, 2: 5 * 60_000, 3: 30 * 60_000 };
/** A job being worked on is left alone this long; after that (the Worker died mid-send) it is picked up again. */
const LEASE_MS = 2 * 60_000;

export interface RelayMessage {
  id: string;
  inbox: InternalInbox;
  view: View;
  /** Null for an old message that kept only its fields. */
  received: Received | null;
  at: number;
  /** From when the dashboard could add test messages; older rows may still be one. */
  isTest: boolean;
  origin: string | null;
  country: string | null;
}

export interface Planned {
  relay_id: string;
  type: DestinationType | "email";
  name: string;
  held: boolean;
  /** The destination, for everything but email. */
  row?: DestinationRow;
  /** The addresses, for email: one message goes to all of them. */
  to?: string[];
}

export interface RelayResult {
  relay_id: string;
  type: DestinationType | "email";
  name: string;
  success: boolean;
  status_code: number | null;
  response_snippet: string | null;
  error?: string;
  error_code?: string;
  /** When the next automatic try is due, if there is one. */
  retry_at: number | null;
}

/**
 * Passes it to the browsers that turned notifications on (push.ts), and to the extension if it wants to hear. Whatever
 * happens there never gets in the way of relaying.
 */
export async function tell(env: Env, happened: Happened): Promise<void> {
  await Promise.all([notifyBrowsers(env, happened), env.EXTENSION?.notify?.(env, happened)].map((job) =>
    Promise.resolve(job).catch((e) => console.error("notify failed", e))));
}

/** Whether email goes through the extension's relay, from an address of its own, rather than a sender the inbox names. */
export const managedEmail = (env: Env): boolean => !!env.EXTENSION?.email;

/** There is an address switched on, and a sender to send from (with accounts, the relay's own address is the sender). */
export function canForward(env: Env, inbox: InternalInbox): boolean {
  return emailRecipients(inbox).length > 0 && (managedEmail(env) || !!inbox.sender_email);
}

const emailPlan = (to: string[], held: boolean): Planned => ({ relay_id: EMAIL_RELAY, type: "email", name: to.join(", "), held, to });

export const destinationRows = async (env: Env, inboxId: string): Promise<DestinationRow[]> =>
  (await env.DB.prepare("SELECT * FROM destinations WHERE mapping_id = ? ORDER BY created_at").bind(inboxId).all<DestinationRow>()).results;

/**
 * Whether one target gets a new message. A target that takes every message gets it by default; a rule can send it to any
 * target, and a rule that holds it back wins over both. `held` is for one that would have had it but for a rule (or its
 * own conditions); a rule-only target nothing sends to is simply not part of the message.
 */
function routing(rules: Rule[]) {
  const sent = new Set<string>();
  const stopped = new Set<string>();
  let nobody = false;
  for (const { action } of rules) {
    if (action.type === "route_to") action.target_ids.forEach((id) => sent.add(id));
    if (action.type === "suppress") {
      if (action.all) nobody = true;
      action.target_ids.forEach((id) => stopped.add(id));
    }
  }
  return (id: string, mode: string, ownConditions: () => boolean): "send" | "held" | "none" => {
    const wanted = sent.has(id) || (mode !== "rule_only" && ownConditions());
    if (wanted && !nobody && !stopped.has(id)) return "send";
    return sent.has(id) || mode !== "rule_only" ? "held" : "none";
  };
}

/** Where a new message has to go. `relayRules` are the inbox's relay rules that it matched. */
export async function planRelays(env: Env, inbox: InternalInbox, fields: [string, string][], opts: { relayRules?: Rule[] } = {}): Promise<Planned[]> {
  const plan: Planned[] = [];
  const decide = routing(opts.relayRules ?? []);
  if (canForward(env, inbox)) {
    const own = () => matchesRules(inbox.forward_rules, fields, inbox.forward_match);
    // An address the account has switched off for every inbox is left out like one the inbox has switched off: skipped, not failed.
    const off = new Set(env.EXTENSION?.email?.off ? (await env.EXTENSION.email.off(env, emailTargets(inbox).filter((t) => t.enabled).map((t) => t.address))).map((a) => a.toLowerCase()) : []);
    const each = emailTargets(inbox).filter((t) => t.enabled && !off.has(t.address.toLowerCase())).map((t) => [t.address, decide(t.id, t.mode, own)] as const);
    const to = each.filter(([, d]) => d === "send").map(([a]) => a);
    const held = each.filter(([, d]) => d === "held").map(([a]) => a);
    if (to.length) plan.push(emailPlan(to, false));
    else if (held.length) plan.push(emailPlan(held, true));
  }
  try {
    for (const row of await destinationRows(env, inbox.id)) {
      if (!row.enabled) continue;
      const d = decide(row.id, row.routing_mode, () => matchesRules(storedRules(row.rules), fields));
      if (d !== "none") plan.push({ relay_id: row.id, type: row.type as DestinationType, name: row.name, held: d === "held", row });
    }
  } catch (e) {
    console.error("couldn't load an inbox's relays", e); // the message is still stored
  }
  return plan;
}

/** The jobs as one insert (D1 counts queries). */
export function jobStatements(env: Env, messageId: string, plan: Planned[], baseUrl: string): D1PreparedStatement[] {
  if (!plan.length) return [];
  const now = Date.now();
  const values = plan.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
  const args = plan.flatMap((p) => [messageId, p.relay_id, p.type, p.name.slice(0, 2600), p.held ? "held" : "pending", p.held ? null : now + LEASE_MS, baseUrl, now]);
  return [env.DB.prepare(`INSERT INTO relay_jobs (message_id, relay_id, type, name, state, next_attempt_at, base_url, updated_at) VALUES ${values}`).bind(...args)];
}

/** The body and headers a webhook gets: what arrived, byte for byte. Only a message stored before that was kept is made up again. */
export function originalFor(m: RelayMessage): Original {
  const headers = m.received?.headers ?? {};
  if (m.received) return { messageId: m.id, body: m.received.bytes, headers, rebuilt: false };
  const { "content-encoding": _encoding, ...rest } = headers;
  void _encoding;
  return { messageId: m.id, body: JSON.stringify(Object.fromEntries(toData(m.view.fields, m.view.content_type))), headers: { ...rest, "content-type": "application/json" }, rebuilt: true };
}

type Send = Omit<RelayResult, "relay_id" | "type" | "name" | "retry_at"> & { retryable: boolean; emailId?: string | null };

async function sendEmail(env: Env, m: RelayMessage, to: string[], baseUrl: string): Promise<Send> {
  const { inbox, view } = m;
  const composed = composeSubmission(inbox, view.fields, { recordId: m.id, origin: m.origin, country: m.country, at: m.at, isTest: m.isTest, event: view.event });
  const subject = view.subject || composed.subject;
  // The raw message goes to an extension's relay, which decides how the email looks; `composed` is for a provider that has nothing of its own.
  const submission: Submission = {
    inbox: { id: inbox.id, name: inbox.name }, subject, fields: view.fields, replyTo: view.reply_to, origin: m.origin, country: m.country,
    at: m.at, recordId: m.id, isTest: m.isTest, url: `${baseUrl}/mail/inbox/${inbox.id}?m=${m.id}`,
  };
  try {
    const res = await sendMail(env, { messageId: m.id, provider: inbox.forward_provider, from: inbox.sender_email, fromName: inbox.sender_name || inbox.name, to, composed: { ...composed, subject, replyTo: view.reply_to }, submission });
    return { success: true, status_code: null, response_snippet: null, retryable: true, emailId: res.messageId ?? null };
  } catch (e) {
    const error = describeError(e);
    console.error("email relay failed", inbox.slug, error.code, error.message, ERROR_HINTS[error.code] ?? "");
    // An error that says `retryable: false` (a sender's allowance used up, say) can't be helped by waiting 5 and 30 minutes.
    const retryable = !(e && typeof e === "object" && (e as { retryable?: unknown }).retryable === false);
    return { success: false, status_code: null, response_snippet: error.message, error: error.message, error_code: error.code, retryable };
  }
}

async function sendDestination(env: Env, m: RelayMessage, row: DestinationRow, baseUrl: string): Promise<Send> {
  const notice = noticeFrom({ inboxName: m.inbox.name, kind: m.inbox.kind, subject: m.view.subject, fields: m.view.fields, url: `${baseUrl}/mail/inbox/${m.inbox.id}?m=${m.id}`, at: m.at });
  notice.original = originalFor(m);
  const a = await deliverRow(env, row, notice);
  const error = a.outcome.ok ? undefined : a.outcome.error;
  return { success: a.outcome.ok, status_code: a.status_code, response_snippet: a.snippet ?? error ?? null, error, retryable: a.retryable };
}

/**
 * Makes the tries a job is due for and records them. `auto` follows the retry schedule, `manual` tries exactly
 * once. A result from an automatic try never overwrites what a manual retry has said since, unless it got through.
 */
async function runJob(env: Env, m: RelayMessage, p: Planned, mode: "auto" | "manual", baseUrl: string, made = 0): Promise<RelayResult> {
  let attempts = made;
  for (;;) {
    let sent: Send;
    try {
      sent = p.type === "email" ? await sendEmail(env, m, p.to!, baseUrl) : await sendDestination(env, m, p.row!, baseUrl);
    } catch (e) {
      console.error("relay failed", p.relay_id, e);
      sent = { success: false, status_code: null, response_snippet: "Couldn't send it.", error: "Couldn't send it.", retryable: true };
    }
    attempts++;
    await logDelivery(env, {
      message_id: m.id, target_id: p.type === "email" ? null : p.relay_id, type: p.type, name: p.name, status_code: sent.status_code,
      success: sent.success, response_snippet: sent.response_snippet, attempt_type: mode === "manual" ? "replay" : "auto",
    });
    const wait = !sent.success && mode === "auto" && sent.retryable ? RETRY_AFTER_MS[attempts] : undefined;
    if (wait === 0) continue;
    const next = wait ? Date.now() + wait : null;
    const guard = mode === "manual" || sent.success ? "" : " AND manual = 0";
    try {
      const writes = [
        env.DB.prepare(`UPDATE relay_jobs SET state = ?, attempts = ?, next_attempt_at = ?, error_code = ?, error = ?, updated_at = ? WHERE message_id = ? AND relay_id = ?${guard}`)
          .bind(sent.success ? "sent" : "failed", attempts, next, sent.error_code ?? null, sent.error?.slice(0, 500) ?? null, Date.now(), m.id, p.relay_id),
      ];
      if (sent.emailId) writes.push(env.DB.prepare("UPDATE messages SET email_id = ? WHERE id = ?").bind(sent.emailId, m.id));
      await env.DB.batch(writes);
    } catch (e) {
      console.error("couldn't record how a relay went", e);
    }
    if (next) await queueRetry(env, m.id, p.relay_id, next - Date.now());
    if (!sent.success && !next && mode === "auto" && !m.isTest) {
      await tell(env, { kind: "relay_failed", inbox: { id: m.inbox.id, name: m.inbox.name }, messageId: m.id, subject: m.view.subject, relay: p.type === "email" ? "Email" : p.name });
    }
    return { relay_id: p.relay_id, type: p.type, name: p.name, success: sent.success, status_code: sent.status_code, response_snippet: sent.response_snippet, error: sent.error, error_code: sent.error_code, retry_at: next };
  }
}

/** The first tries for a new message. Never throws. */
export function dispatch(env: Env, m: RelayMessage, plan: Planned[], baseUrl: string): Promise<RelayResult[]> {
  return Promise.all(plan.filter((p) => !p.held).map((p) => runJob(env, m, p, "auto", baseUrl)));
}

/**
 * Retry (or send for the first time) by hand, whatever the relay's conditions say. Any automatic tries still scheduled
 * are dropped first.
 */
export async function retryByHand(env: Env, m: RelayMessage, plan: Planned[], baseUrl: string): Promise<RelayResult[]> {
  if (!plan.length) return [];
  const now = Date.now();
  await env.DB.batch(plan.map((p) =>
    env.DB.prepare(
      `INSERT INTO relay_jobs (message_id, relay_id, type, name, state, manual, base_url, updated_at) VALUES (?, ?, ?, ?, 'pending', 1, ?, ?)
       ON CONFLICT(message_id, relay_id) DO UPDATE SET manual = 1, next_attempt_at = NULL, name = excluded.name, updated_at = excluded.updated_at`,
    ).bind(m.id, p.relay_id, p.type, p.name.slice(0, 2600), baseUrl, now),
  ));
  return Promise.all(plan.map((p) => runJob(env, m, p, "manual", baseUrl)));
}

/**
 * Which addresses an email that is being sent again goes to: those it was going to, if they are still switched on.
 */
export const stillWanted = (inbox: InternalInbox, jobName: string): string[] => {
  const was = jobName.split(", ");
  return emailRecipients(inbox).filter((a) => was.includes(a));
};

/**
 * The relays a message can be sent to by hand: the email one if it is set up, and the inbox's destinations. For a message
 * whose email failed (`emailJob`), email means the addresses it failed for.
 */
export async function availableRelays(env: Env, inbox: InternalInbox, emailJob?: string): Promise<Planned[]> {
  const rows = await destinationRows(env, inbox.id);
  const wanted = emailJob === undefined ? [] : stillWanted(inbox, emailJob);
  return [
    ...(canForward(env, inbox) ? [emailPlan(wanted.length ? wanted : emailRecipients(inbox), false)] : []),
    ...rows.map((row): Planned => ({ relay_id: row.id, type: row.type as DestinationType, name: row.name, held: !row.enabled, row })),
  ];
}

export interface DueJob { message_id: string; relay_id: string; type: string; name: string; attempts: number; base_url: string }

/**
 * Takes up to `limit` jobs that are due, so that two runs can't both send one. Only messages still in the inbox.
 * It runs every minute: CROSS JOIN keeps SQLite starting from the due jobs, or it would walk every stored message.
 */
export async function claimDue(env: Env, limit: number, now = Date.now()): Promise<DueJob[]> {
  return (await env.DB.prepare(
    `UPDATE relay_jobs SET next_attempt_at = ? WHERE rowid IN (
       SELECT j.rowid FROM relay_jobs j CROSS JOIN messages m ON m.id = j.message_id
       WHERE j.next_attempt_at <= ? AND j.manual = 0 AND m.status = 'received' AND m.trashed_at IS NULL ORDER BY j.next_attempt_at LIMIT ?
     ) RETURNING message_id, relay_id, type, name, attempts, base_url`,
  ).bind(now + LEASE_MS, now, limit).all<DueJob>()).results;
}

/**
 * Takes one job, if it is due by `now` (give or take `early`), for the relay queue (relay-queue.ts). Null when there is
 * nothing to do: sent, retried by hand, not due, already taken by the cron, or its message is no longer in the inbox.
 */
export async function claimOne(env: Env, messageId: string, relayId: string, now = Date.now(), early = 0): Promise<DueJob | null> {
  return env.DB.prepare(
    `UPDATE relay_jobs SET next_attempt_at = ? WHERE message_id = ? AND relay_id = ? AND next_attempt_at <= ? AND manual = 0
       AND EXISTS (SELECT 1 FROM messages m WHERE m.id = relay_jobs.message_id AND m.status = 'received' AND m.trashed_at IS NULL)
     RETURNING message_id, relay_id, type, name, attempts, base_url`,
  ).bind(now + LEASE_MS, messageId, relayId, now + early).first<DueJob>();
}

/** Stops the automatic tries for one job, saying why. */
export async function giveUp(env: Env, job: DueJob, why: string): Promise<void> {
  await env.DB.prepare("UPDATE relay_jobs SET state = 'failed', next_attempt_at = NULL, error = ?, updated_at = ? WHERE message_id = ? AND relay_id = ?")
    .bind(why, Date.now(), job.message_id, job.relay_id).run();
}

/** The tries one claimed job is due for. */
export async function retryDue(env: Env, m: RelayMessage, job: DueJob): Promise<void> {
  const relay = (await availableRelays(env, m.inbox)).find((p) => p.relay_id === job.relay_id);
  const off = "This relay was switched off before it could be retried.";
  if (!relay || relay.held) return giveUp(env, job, off);
  if (relay.type === "email") {
    // Only the addresses it was going to, never everyone who is on the list now.
    relay.to = stillWanted(m.inbox, job.name);
    relay.name = relay.to.join(", ");
    if (!relay.to.length) return giveUp(env, job, off);
  }
  await runJob(env, m, { ...relay, held: false }, "auto", job.base_url, job.attempts);
}
