// What a stored request looks like as a message. Run at view time (list, open, search results, export, read API) and
// again when it is relayed, so the stored copy stays the only source. It never throws: a body that can't be read as
// its content type is shown as text.

import type { MessageStatus } from "../shared/types";
import type { InternalInbox } from "./inboxes";
import { cleanLine, cleanText, parseEntries, toFields, type Fields, type ParsedPayload } from "./payload";
import { isEmail } from "./filters";
import { subjectFor } from "./mail";
import { fullPayload } from "./storage";
import { gunzipBase64 } from "../shared/gzip";
import { parseHeaders, unpackBody, type Received } from "./stored";
import { bodyFromBucket, MissingBodyError } from "./bodies";
import type { Env } from "./env";

export type ViewInbox = Pick<InternalInbox, "name" | "subject_template" | "reply_to_field" | "honeypot_field">;

/** What was recorded about the receipt. */
export interface Receipt {
  status: MessageStatus;
  is_test: number | boolean;
  error_code: string | null;
  auth_via: string | null;
}

export interface View {
  fields: Fields;
  subject: string;
  reply_to: string | null;
  content_type: ParsedPayload["contentType"] | null;
  event: string | null;
}

/** What the sender says happened, from its event header: "github:issues", "gitlab:Push Hook". Only used for display. */
export function eventOf(headers: Record<string, string>, authVia: string | null): string | null {
  if (authVia === "origin") return null; // a website visitor can put anything in a header
  for (const [source, name] of [["github", "x-github-event"], ["gitlab", "x-gitlab-event"], ["shopify", "x-shopify-topic"]]) {
    const value = cleanLine(headers[name] ?? "", 50);
    if (value) return `${source}:${value}`;
  }
  return null;
}

/**
 * GitHub's default content type wraps its JSON in a single form field called `payload`; either choice in GitHub should
 * read the same. Returns the body and content type to parse.
 */
export function unwrapGithub(r: Received, authVia: string | null): { bytes: Uint8Array; contentType: string } {
  const contentType = r.headers["content-type"] ?? "";
  const fromGithub = authVia !== "origin" && (r.headers["x-github-event"] !== undefined || r.headers["x-hub-signature-256"] !== undefined);
  if (fromGithub) {
    if (contentType.toLowerCase().includes("application/x-www-form-urlencoded")) {
      const form = [...new URLSearchParams(new TextDecoder().decode(r.bytes))];
      if (form.length === 1 && form[0][0] === "payload" && form[0][1].startsWith("{")) {
        return { bytes: new TextEncoder().encode(form[0][1]), contentType: "application/json" };
      }
    }
  }
  return { bytes: r.bytes, contentType };
}

/** Every field the body holds, as text. */
export async function readFields(r: Received, authVia: string | null): Promise<{ fields: Fields; contentType: ParsedPayload["contentType"] }> {
  if (!r.bytes.length) return { fields: [], contentType: "text" };
  const { bytes, contentType } = unwrapGithub(r, authVia);
  try {
    const { entries, kind } = await parseEntries(bytes, contentType);
    return { fields: toFields(entries), contentType: kind };
  } catch {
    return { fields: [["text", cleanText(new TextDecoder().decode(bytes))]], contentType: "text" };
  }
}

const value = (fields: Fields, name: string) => fields.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? "";

export async function viewOf(r: Received, inbox: ViewInbox, receipt: Receipt): Promise<View> {
  const parsed = await readFields(r, receipt.auth_via);
  // Control fields are for PostSink, not part of the message. A caught honeypot shows what the bot put in it.
  const hidden = new Set(["cf-turnstile-response", "_redirect"]);
  const trap = inbox.honeypot_field.toLowerCase();
  let fields = parsed.fields.filter(([k, v]) => !hidden.has(k.toLowerCase()) && !(k.toLowerCase() === trap && (receipt.status === "received" || !v)));
  // A field left blank is not listed. This is only how it is shown: what is stored, and what a webhook gets, is whole.
  if (receipt.status === "received") fields = fields.filter(([, v]) => v !== "");
  const event = eventOf(r.headers, receipt.auth_via);
  let subject = receipt.error_code === "invalid_signature" ? "Signature check failed" : subjectFor(inbox, fields, event);
  if (receipt.is_test) subject = `[Test] ${subject}`;
  const replyTo = receipt.status === "received" && inbox.reply_to_field ? value(fields, inbox.reply_to_field) : "";
  return { fields, subject: subject.slice(0, 300), reply_to: replyTo && isEmail(replyTo) ? replyTo : null, content_type: parsed.contentType, event };
}

/** The columns a stored message is read from. The `payload` group is only filled on messages stored before version 11. */
export const SOURCE_COLUMNS = ["status", "is_test", "error_code", "auth_via", "headers", "body", "body_gz", "body_key", "body_size", "payload", "payload_gz", "subject", "reply_to", "content_type", "event"] as const;

export interface SourceRow extends Receipt {
  headers: string | null;
  body: unknown;
  body_gz: number;
  /** Set when the body is in the R2 bucket instead of `body`. */
  body_key?: string | null;
  body_size?: number | null;
  payload: string;
  payload_gz?: string | null;
  subject: string;
  reply_to: string | null;
  content_type: string | null;
  event: string | null;
}

const isLegacy = (r: SourceRow) => (r.body === null || r.body === undefined) && !r.body_key;

/** The preview kept beside a body in the bucket (pipeline.ts), or null for a row without one. */
export function storedPreview(r: SourceRow): View | null {
  if (!r.body_key || r.payload === "[]") return null;
  try {
    return { fields: JSON.parse(r.payload) as Fields, subject: r.subject, reply_to: r.reply_to, content_type: r.content_type as View["content_type"], event: r.event };
  } catch {
    return null;
  }
}

/**
 * The request as it arrived. Null for an old message that only kept its fields. For a body kept in R2 it throws when the
 * bucket can't hand it over (`MissingBodyError` when it never will), so that nothing empty is ever sent on in its place.
 */
export async function receivedOf(env: Env, row: SourceRow & { raw_gz?: string | null }): Promise<Received | null> {
  if (row.body_key) return { bytes: await unpackBody(await bodyFromBucket(env, row.body_key), row.body_gz), headers: parseHeaders(row.headers) };
  try {
    if (!isLegacy(row)) return { bytes: await unpackBody(row.body, row.body_gz), headers: parseHeaders(row.headers) };
    return row.raw_gz ? { bytes: new TextEncoder().encode(await gunzipBase64(row.raw_gz)), headers: parseHeaders(row.headers) } : null;
  } catch (e) {
    console.error("couldn't unpack a stored request", e);
    return null;
  }
}

export async function viewRow(env: Env, row: SourceRow, inbox: ViewInbox): Promise<View> {
  if (!isLegacy(row)) {
    let received: Received | null = null;
    try {
      received = await receivedOf(env, row);
    } catch (e) {
      console.error("couldn't fetch a stored body", row.body_key, e);
      const why = e instanceof MissingBodyError ? e.message : "The message body couldn't be fetched from R2. Try again.";
      return { fields: [["error", why]], subject: "Message body unavailable", reply_to: null, content_type: null, event: null };
    }
    return viewOf(received ?? { bytes: new Uint8Array(0), headers: parseHeaders(row.headers) }, inbox, row);
  }
  let fields: Fields = [];
  try { fields = JSON.parse(await fullPayload(row.payload, row.payload_gz ?? null)) as Fields; } catch { /* keep empty */ }
  return { fields, subject: row.subject, reply_to: row.reply_to, content_type: row.content_type as View["content_type"], event: row.event };
}

/**
 * Turning a stored request into a message costs CPU, which Workers Free rations, and a body in R2 costs a fetch, so a
 * page of messages ends early once it has held this much. Returns how many of `rows` fit (always at least one).
 */
export function pageThatFits(rows: { body: unknown; body_gz: number; body_key?: string | null; body_size?: number | null; payload_gz?: string | null }[], maxBytes = 512 * 1024, maxPacked = 10): number {
  let bytes = 0;
  let packed = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.body_gz || r.body_key || r.payload_gz) packed++;
    bytes += r.body_size ?? (typeof r.body === "string" ? r.body.length : ((r.body as ArrayLike<number> | null)?.length ?? 0));
    if (i > 0 && (packed > maxPacked || bytes > maxBytes)) return i;
  }
  return rows.length;
}
