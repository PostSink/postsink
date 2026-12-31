import { HELD } from "./spam-status";
import type { Env } from "./env";
import type { MessageStatus } from "../shared/types";
import type { InternalInbox } from "./inboxes";
import { uuid } from "./crypto";
import { packBody, type Received } from "./stored";
import { placeBody } from "./bodies";
import { viewOf, type View } from "./view";
import { previewOf } from "./storage";
import { MAX_FIELDS } from "./payload";
import { dispatch, planRelays, jobStatements, tell, type RelayResult } from "./relays";
import { countHits } from "./rules";
import { fileUnder } from "./categories";
import type { Rule } from "../shared/rules";

/** What is recorded about a receipt, beside the request itself. */
export interface SubmissionMeta {
  visitorHash: string | null;
  country: string | null;
  origin: string | null;
  userAgent: string | null;
  authVia: "api_key" | "url_key" | "signature" | "origin" | "dashboard";
  /** Large bodies may go to the R2 bucket (see bodies.ts). */
  toR2?: boolean;
  startedAt: number;
  /** The source that let it in; none on an inbox from before there were sources. */
  sourceId?: string;
}

export interface RecordInput {
  id?: string;
  inbox: InternalInbox;
  status: MessageStatus;
  received: Received;
  meta: SubmissionMeta;
  /** Why a message was rejected as spam. */
  error?: { code: string; message: string } | null;
  /** Kept for the record: in the inbox, but read and out of the way from the start. */
  archived?: boolean;
  /** The categories it is filed under. */
  categories?: string[];
  /**
   * Kept for an account past its allowance (Extension.allowance said "hold"): stored as `filtered` with the error code `held`
   * (HELD), which no folder, count or export shows, and nothing relays. The service releases it by making it `received`.
   */
  held?: boolean;
}

const viewFor = (r: RecordInput): Promise<View> =>
  viewOf(r.received, r.inbox, { status: r.status, is_test: false, error_code: r.error?.code ?? null, auth_via: r.meta.authVia });

/**
 * The row for one message: the request as it arrived, and the facts of its receipt. Nothing derived from the body, except
 * that under an extension's `BucketRule` a row whose body is in the bucket keeps a preview, so a list needn't fetch it.
 */
async function insertMessage(env: Env, id: string, r: RecordInput, at: number, view?: View): Promise<{ statement: D1PreparedStatement; key: string | null }> {
  const stored = await placeBody(env, !!r.meta.toR2, r.inbox.id, id, await packBody(r.received.bytes), r.received.bytes.length);
  const preview = stored.body_key && env.TENANT !== undefined && env.EXTENSION?.bucket ? (view ?? (await viewFor(r))) : null;
  const statement = env.DB.prepare(
    `INSERT INTO messages (id, mapping_id, status, is_test, error_code, error_message, subject, payload, reply_to, content_type, event,
       headers, body, body_gz, body_key, body_size, visitor_hash, country, origin, user_agent, auth_via, duration_ms, created_at, read_at, archived_at, source_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id,
    r.inbox.id,
    r.held ? "filtered" : r.status,
    0, // is_test: only rows from when the dashboard could add test messages have it set
    r.held ? HELD : (r.error?.code ?? null),
    r.held ? "Kept past the account's allowance" : (r.error?.message ?? null),
    preview?.subject ?? "",
    preview ? JSON.stringify(previewOf(preview.fields.slice(0, MAX_FIELDS))) : "[]",
    preview?.reply_to ?? null,
    preview?.content_type ?? null,
    preview?.event ?? null,
    JSON.stringify(r.received.headers),
    stored.body,
    stored.body_gz,
    stored.body_key,
    r.received.bytes.length,
    r.meta.visitorHash,
    r.meta.country,
    r.meta.origin?.slice(0, 200) ?? null,
    r.meta.userAgent?.slice(0, 300) ?? null,
    r.meta.authVia,
    at - r.meta.startedAt,
    at,
    r.archived ? at : null,
    r.archived ? at : null,
    r.meta.sourceId || null,
  );
  return { statement, key: stored.body_key };
}

/** Writes the row (and whatever goes with it). If that fails, the object just put in the bucket is taken out again. */
async function commit(env: Env, key: string | null, statements: D1PreparedStatement[]): Promise<void> {
  try {
    await env.DB.batch(statements);
  } catch (e) {
    if (key) await env.BUCKET?.delete(key).catch(() => {});
    throw e;
  }
}

/** Stores one message that goes nowhere else: spam (`filtered`), or one a rule archives. `rules` are those that matched it. */
export async function recordMessage(env: Env, r: RecordInput, rules: Rule[] = []): Promise<string> {
  const id = r.id ?? uuid();
  const at = Date.now();
  const { statement, key } = await insertMessage(env, id, r, at);
  await commit(env, key, [statement, ...fileUnder(env, id, at, r.inbox.id, r.categories ?? []), ...countHits(env, rules)]);
  return id;
}

export interface Accepted {
  id: string;
  view: View;
  /** Makes the first attempts. Run it after answering the sender. */
  relay(): Promise<RelayResult[]>;
}

/**
 * Puts an accepted message in the inbox together with a job for every relay it has to go to, in one write, so a message
 * is never stored without its relays being on the list. `baseUrl` is where the dashboard is, for links in notifications.
 */
export async function acceptMessage(env: Env, inbox: InternalInbox, received: Received, meta: SubmissionMeta, baseUrl: string, opts: { relayRules?: Rule[]; labelRules?: Rule[]; categories?: string[] } = {}): Promise<Accepted> {
  const id = uuid();
  const at = Date.now();
  const input: RecordInput = { inbox, status: "received", received, meta };
  const view = await viewFor(input);
  const jobs = await planRelays(env, inbox, view.fields, opts);
  const insert = await insertMessage(env, id, input, at, view);
  await commit(env, insert.key, [insert.statement, ...fileUnder(env, id, at, inbox.id, opts.categories ?? []), ...jobStatements(env, id, jobs, baseUrl), ...countHits(env, [...(opts.labelRules ?? []), ...(opts.relayRules ?? [])])]);
  const message = { id, inbox, view, received, at, isTest: false, origin: meta.origin, country: meta.country };
  const relay = async () => {
    const [results] = await Promise.all([
      dispatch(env, message, jobs, baseUrl),
      tell(env, { kind: "message", inbox: { id: inbox.id, name: inbox.name }, messageId: id, subject: view.subject, fields: view.fields, categories: opts.categories ?? [] }),
    ]);
    return results;
  };
  return { id, view, relay };
}
