import { spamOf } from "./spam-status";
import { isSealed } from "./secret-box";
import type { Env } from "./env";
import type { ApiKey, Filters, ForwardProvider, Inbox, InboxKind, InboxMode, InboxWithStats, MatchMode, MatchRule } from "../shared/types";
import { DEFAULT_FILTERS, NO_FILTERS } from "../shared/types";
import { isEmail, normalizeFilters } from "./filters";
import { normalizeOrigin } from "./origins";
import { isValidFieldName } from "./payload";
import { parseRules, storedRules } from "./match";
import { SIGNING_SCHEMES } from "./signing";
import { emailStateSql } from "./relay-state";
import { accountEnv, mainDb, ownerOfAddress } from "./shards";

/** A row of the `mappings` table (the table behind inboxes; see the naming note in schema.ts). */
export interface InboxRow {
  id: string;
  slug: string;
  /** The short address (address.ts); null only on a row a migration hasn't reached. */
  short: string | null;
  name: string;
  description: string;
  status: "active" | "paused";
  mode: InboxMode;
  sender_email: string;
  sender_name: string;
  subject_template: string;
  reply_to_field: string;
  kind: string;
  signing_scheme: string;
  signing_secret: string;
  forward_rules: string;
  forward_match: string;
  forward_enabled: number;
  forward_provider: string;
  forward_to: string;
  forward_modes: string;
  drop_response: string;
  dropped_count: number;
  allowed_origins: string;
  honeypot_field: string;
  turnstile_secret: string;
  filters: string;
  rate_limit_max: number;
  rate_limit_window: number;
  daily_limit: number;
  retention_days: number | null;
  created_at: number;
  updated_at: number;
  user_id: string;
  one: number;
}

export type InternalInbox = Inbox & { _turnstile_secret: string; _signing_secret: string; _owner: string };

function parseJson<T>(s: string, fallback: T): T {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export function rowToInbox(r: InboxRow): InternalInbox {
  return {
    id: r.id,
    one: !!r.one,
    slug: r.slug,
    short: r.short ?? null,
    name: r.name,
    description: r.description,
    status: r.status,
    mode: r.mode,
    kind: r.kind === "form" || r.kind === "webhook" ? r.kind : "generic",
    forward_enabled: !!r.forward_enabled,
    forward_provider: r.forward_provider === "resend" ? "resend" : "cloudflare",
    forward_to: parseJson<string[]>(r.forward_to, []),
    forward_modes: parseJson<Inbox["forward_modes"]>(r.forward_modes ?? "{}", {}),
    drop_response: r.drop_response === "forbid" ? "forbid" : "accept",
    dropped_count: r.dropped_count ?? 0,
    sender_email: r.sender_email,
    sender_name: r.sender_name,
    subject_template: r.subject_template,
    reply_to_field: r.reply_to_field,
    allowed_origins: parseJson<string[]>(r.allowed_origins, []),
    honeypot_field: r.honeypot_field,
    // Stored sealed (secret-box.ts), so there is nothing readable to show the end of; one from before that shows its last four.
    turnstile_secret: !r.turnstile_secret ? "" : isSealed(r.turnstile_secret) ? "••••••••" : "••••" + r.turnstile_secret.slice(-4),
    turnstile_enabled: !!r.turnstile_secret,
    filters: NO_FILTERS,
    rate_limit_max: r.rate_limit_max,
    rate_limit_window: r.rate_limit_window,
    daily_limit: r.daily_limit,
    retention_days: r.retention_days,
    created_at: r.created_at,
    updated_at: r.updated_at,
    _turnstile_secret: r.turnstile_secret,
    _signing_secret: r.signing_secret ?? "",
    _owner: r.user_id ?? "",
    forward_rules: storedRules(r.forward_rules ?? "[]"),
    forward_match: r.forward_match === "any" ? "any" : "all",
    signing_scheme: (r.mode === "server" && r.signing_secret && SIGNING_SCHEMES.find((s) => s === r.signing_scheme)) || "",
    signing_configured: r.mode === "server" && !!r.signing_scheme && !!r.signing_secret,
  };
}

/** Strips internal fields before returning to the dashboard. */
export function publicInbox(m: InternalInbox): Inbox {
  const { _turnstile_secret, _signing_secret, _owner, ...rest } = m;
  void _turnstile_secret; void _signing_secret; void _owner;
  return rest;
}

/** With accounts, work on inboxes or messages always runs for one account. A query outside one is a bug, so it fails. */
export class UnscopedQueryError extends Error {
  constructor() { super("A query on inboxes or messages ran outside any account."); this.name = "UnscopedQueryError"; }
}

/** The account a query is for (none without accounts); throws when accounts exist and none is set. */
export function tenantFor(env: Env): string | undefined {
  if (env.TENANT === undefined && env.EXTENSION) throw new UnscopedQueryError();
  return env.TENANT;
}

/**
 * The condition that keeps a query to the signed-in user's inboxes (always true without accounts). `column` is the
 * `user_id` column as the query names it. Every dashboard query that reaches `mappings` or `messages` includes it, or
 * runs under a path whose inbox or message the dashboard has already checked (see the guard test in scoping.test.ts).
 */
export function ownedBy(env: Env, column = "user_id"): { sql: string; args: string[] } {
  const tenant = tenantFor(env);
  return tenant === undefined ? { sql: "1 = 1", args: [] } : { sql: `${column} = ?`, args: [tenant] };
}

/** The same, for a query on `messages` that doesn't join `mappings`. */
export function ownedMessages(env: Env, column = "mapping_id"): { sql: string; args: string[] } {
  const tenant = tenantFor(env);
  return tenant === undefined ? { sql: "1 = 1", args: [] } : { sql: `${column} IN (SELECT id FROM mappings WHERE user_id = ?)`, args: [tenant] };
}

export async function getInboxById(env: Env, id: string): Promise<InternalInbox | null> {
  const mine = ownedBy(env);
  const r = await env.DB.prepare(`SELECT * FROM mappings WHERE id = ? AND ${mine.sql}`).bind(id, ...mine.args).first<InboxRow>();
  return r ? rowToInbox(r) : null;
}

/**
 * Addresses this isolate looked up and found no inbox at, until when (ms). Every new inbox gets a fresh random address, so
 * one that wasn't there won't be there soon after either, and someone posting to made-up addresses costs no D1 reads.
 */
const missingByDb = new WeakMap<object, Map<string, number>>();
const MISSING_FOR_MS = 5 * 60_000;
const MISSING_KEEP = 5000;

/** Per main database (as ensureSchema's memo is per binding), so two deployments never share one. */
function missingIn(env: Env): Map<string, number> {
  const db = mainDb(env);
  let m = missingByDb.get(db);
  if (!m) missingByDb.set(db, (m = new Map()));
  return m;
}

export async function getInboxBySlug(env: Env, slug: string): Promise<InternalInbox | null> {
  if (!slug || slug.length > 100) return null;
  const missing = missingIn(env);
  if ((missing.get(slug) ?? 0) > Date.now()) return null;
  // With shards, an address made since there were shards says whose it is, and so which shard it is on; any other is on main.
  const owner = env.TENANT === undefined ? await ownerOfAddress(env, slug) : null;
  const db = owner === null ? (env.TENANT === undefined ? mainDb(env) : env.DB) : (await accountEnv(env, owner)).DB;
  // Either of an inbox's addresses, which work alike: the short one (address.ts) or the full one.
  const r = await db.prepare("SELECT * FROM mappings WHERE slug = ?1 OR short = ?1").bind(slug).first<InboxRow>();
  if (r) return rowToInbox(r);
  if (missing.size >= MISSING_KEEP) missing.clear();
  missing.set(slug, Date.now() + MISSING_FOR_MS);
  return null;
}

/** For an address that was just given an inbox in this isolate. */
export function forgetMissing(env: Env, slug: string): void {
  missingIn(env).delete(slug);
}

/** How stale a key's "last used" may get: refreshing it on every request would be a D1 write per message. */
export const KEY_SEEN_EVERY_MS = 15 * 60_000;

/** The write that records a key as used just now, or null when what's recorded is recent enough. */
export function keySeen(env: Env, key: { id: string; last_used_at: number | null }): D1PreparedStatement | null {
  const now = Date.now();
  if (key.last_used_at !== null && now - key.last_used_at < KEY_SEEN_EVERY_MS) return null;
  return env.DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(now, key.id);
}

/**
 * Counts in the sidebar stop here: past it the dashboard shows "999+". Each count reads at most this many index entries of
 * its inbox, so the sidebar costs the same however much mail there is.
 */
export const STAT_CAP = 1000;

/** How many messages of inbox `mp.id` one of the folder indexes holds that also meet `where`, up to STAT_CAP. */
const capped = (index: string, where: string) =>
  `(SELECT COUNT(*) FROM (SELECT 1 FROM messages m INDEXED BY ${index} WHERE m.mapping_id = mp.id AND ${where} LIMIT ${STAT_CAP}))`;

/**
 * Every inbox with its counts. `total` (every message in an inbox, which has to be counted one by one) only when asked
 * for, by the settings page; otherwise null. The rest read the folder indexes (schema.ts, version 17).
 */
export async function listInboxesWithStats(env: Env, opts: { totals?: boolean } = {}): Promise<InboxWithStats[]> {
  const mine = ownedBy(env, "mp.user_id");
  const theirs = ownedMessages(env);
  const total = opts.totals ? "(SELECT COUNT(*) FROM messages m INDEXED BY idx_messages_mapping_created WHERE m.mapping_id = mp.id AND m.status = 'received' AND m.trashed_at IS NULL)" : "NULL";
  const [{ results: rows }, { results: dest }] = await Promise.all([
    env.DB.prepare(
      `SELECT mp.*,
         ${total} AS stat_total,
         ${capped("idx_messages_unread_inbox", "m.read_at IS NULL AND m.status = 'received' AND m.archived_at IS NULL AND m.trashed_at IS NULL")} AS stat_unread,
         ${capped("idx_messages_spam", `${spamOf("m")} AND m.trashed_at IS NULL`)} AS stat_spam,
         ${capped("idx_messages_failed", `m.relay_failed = 1 AND m.status = 'received' AND m.trashed_at IS NULL AND ${emailStateSql("m")} = 'failed'`)} AS stat_forward_failed,
         ${capped("idx_messages_failed", "m.relay_failed = 1 AND m.status = 'received' AND m.trashed_at IS NULL")} AS stat_relay_failed,
         (SELECT m.created_at FROM messages m INDEXED BY idx_messages_mapping_created WHERE m.mapping_id = mp.id AND m.status = 'received' AND m.trashed_at IS NULL ORDER BY m.created_at DESC LIMIT 1) AS stat_last_at
       FROM mappings mp WHERE ${mine.sql} ORDER BY mp.created_at ASC`,
    ).bind(...mine.args).all<InboxRow & { stat_total: number | null; stat_unread: number; stat_spam: number; stat_forward_failed: number; stat_relay_failed: number; stat_last_at: number | null }>(),
    env.DB.prepare(`SELECT mapping_id, COUNT(*) AS n, SUM(last_status = 'failed') AS failed FROM destinations WHERE enabled = 1 AND ${theirs.sql} GROUP BY mapping_id`).bind(...theirs.args).all<{ mapping_id: string; n: number; failed: number }>(),
  ]);
  return rows.map(({ stat_total, stat_unread, stat_spam, stat_forward_failed, stat_relay_failed, stat_last_at, ...r }) => {
    const d = dest.find((x) => x.mapping_id === r.id);
    return {
      ...publicInbox(rowToInbox(r as InboxRow)),
      stats: { total: stat_total, unread: stat_unread, spam: stat_spam, forward_failed: stat_forward_failed, relay_failed: stat_relay_failed, destinations: d?.n ?? 0, destination_failed: d?.failed ?? 0, last_at: stat_last_at },
    };
  });
}

export function rowToKey(r: Record<string, unknown>): ApiKey {
  return {
    id: r.id as string,
    inbox_id: r.mapping_id as string,
    name: r.name as string,
    source_id: (r.source_id as string | null) ?? null,
    scope: r.scope === "read" || r.scope === "hook" ? r.scope : "send",
    prefix: r.prefix as string,
    created_at: r.created_at as number,
    last_used_at: (r.last_used_at as number | null) ?? null,
    revoked_at: (r.revoked_at as number | null) ?? null,
  };
}

// ---- input validation ---------------------------------------------------------------------

export interface InboxInput {
  slug: string;
  name: string;
  description: string;
  mode: InboxMode;
  kind: InboxKind;
  forward_rules: MatchRule[];
  forward_match: MatchMode;
  status: "active" | "paused";
  forward_enabled: boolean;
  forward_provider: ForwardProvider;
  forward_to: string[];
  sender_email: string;
  sender_name: string;
  subject_template: string;
  reply_to_field: string;
  allowed_origins: string[];
  honeypot_field: string;
  turnstile_secret?: string; // undefined = keep existing
  filters: Filters;
  rate_limit_max: number;
  rate_limit_window: number;
  daily_limit: number;
  retention_days: number | null;
  drop_response: "accept" | "forbid";
}

export const MAX_FORWARD_RECIPIENTS = 10;
export const DEFAULT_SUBJECT = "[{{inbox}}] New message from {{name}}";

export class ValidationError extends Error {
  constructor(
    message: string,
    public field?: string,
  ) {
    super(message);
  }
}


function str(v: unknown, field: string, max: number, required = false): string {
  if (v === undefined || v === null) {
    if (required) throw new ValidationError(`${field} is required`, field);
    return "";
  }
  if (typeof v !== "string") throw new ValidationError(`${field} must be a string`, field);
  const t = v.trim();
  if (required && !t) throw new ValidationError(`${field} is required`, field);
  if (t.length > max) throw new ValidationError(`${field} is too long (max ${max})`, field);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(t)) throw new ValidationError(`${field} contains control characters`, field);
  return t;
}

function int(v: unknown, field: string, min: number, max: number, def: number): number {
  if (v === undefined || v === null || v === "") return def;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) throw new ValidationError(`${field} must be a number`, field);
  if (n < min || n > max) throw new ValidationError(`${field} must be between ${min} and ${max}`, field);
  return Math.round(n);
}

/** `managed`: email goes out through the extension's relay, so there is no sender address to ask for. */
export function parseInboxInput(body: unknown, existing?: InternalInbox, managed = false): InboxInput {
  if (!body || typeof body !== "object") throw new ValidationError("Invalid body");
  const b = body as Record<string, unknown>;
  const pick = <T>(key: string, fallback: T): unknown => (b[key] !== undefined ? b[key] : fallback);

  // The public address (/v1/send/<slug>) is a random UUID made once at creation. It is never read from the request,
  // so it can't be edited, guessed from the name, or collide with another inbox.
  const slug = existing?.slug ?? crypto.randomUUID();
  const name = str(pick("name", existing?.name), "name", 80, true);
  const description = str(pick("description", existing?.description ?? ""), "description", 300);
  const mode = pick("mode", existing?.mode);
  if (mode !== "server" && mode !== "browser") throw new ValidationError("mode must be 'server' or 'browser'", "mode");
  // What it's for is only a label. A new inbox without one is a form if it takes posts from a website, otherwise general.
  const kindIn = pick("kind", existing?.kind ?? (mode === "browser" ? "form" : "generic"));
  if (kindIn !== "form" && kindIn !== "webhook" && kindIn !== "generic") throw new ValidationError("kind must be 'form', 'webhook' or 'generic'", "kind");
  const kind: InboxKind = kindIn;
  const rulesIn = parseRules(pick("forward_rules", existing?.forward_rules ?? []));
  if (!rulesIn.ok) throw new ValidationError(rulesIn.message, "forward_rules");
  const forward_rules = rulesIn.rules;
  const forward_match = pick("forward_match", existing?.forward_match ?? "all");
  if (forward_match !== "all" && forward_match !== "any") throw new ValidationError("forward_match must be 'all' or 'any'", "forward_match");
  const status = pick("status", existing?.status ?? "active");
  if (status !== "active" && status !== "paused") throw new ValidationError("status must be 'active' or 'paused'", "status");

  // Email forwarding is optional. The addresses are kept while it's switched off, so turning it back on needs no retyping.
  const forward_enabled = pick("forward_enabled", existing?.forward_enabled ?? false);
  if (typeof forward_enabled !== "boolean") throw new ValidationError("forward_enabled must be true or false", "forward_enabled");
  const providerIn = pick("forward_provider", existing?.forward_provider ?? "cloudflare");
  if (providerIn !== "cloudflare" && providerIn !== "resend") throw new ValidationError("forward_provider must be 'cloudflare' or 'resend'", "forward_provider");
  const forward_provider: ForwardProvider = providerIn;
  const toIn = pick("forward_to", existing?.forward_to ?? []);
  if (!Array.isArray(toIn)) throw new ValidationError("forward_to must be a list of email addresses", "forward_to");
  if (toIn.length > MAX_FORWARD_RECIPIENTS) throw new ValidationError(`At most ${MAX_FORWARD_RECIPIENTS} addresses`, "forward_to");
  const forward_to: string[] = [];
  for (const raw of toIn) {
    const e = str(raw, "forward_to", 254).toLowerCase();
    if (!isEmail(e)) throw new ValidationError(`"${e}" is not a valid email address`, "forward_to");
    if (!forward_to.includes(e)) forward_to.push(e);
  }
  const sender_email = str(pick("sender_email", existing?.sender_email ?? ""), "sender_email", 254).toLowerCase();
  if (sender_email && !isEmail(sender_email)) throw new ValidationError("sender_email is not a valid email address", "sender_email");
  const sender_name = str(pick("sender_name", existing?.sender_name ?? ""), "sender_name", 80);
  if (forward_enabled) {
    if (forward_to.length === 0) throw new ValidationError("Add at least one address to forward to, or switch forwarding off", "forward_to");
    if (!sender_email && !managed) throw new ValidationError("Choose the address forwarded emails are sent from", "sender_email");
  }

  const subject_template = str(pick("subject_template", existing?.subject_template ?? DEFAULT_SUBJECT), "subject_template", 200, true);
  const reply_to_field = str(pick("reply_to_field", existing?.reply_to_field ?? "email"), "reply_to_field", 64);
  if (reply_to_field && !isValidFieldName(reply_to_field)) throw new ValidationError("reply_to_field is not a valid field name", "reply_to_field");
  const honeypot_field = str(pick("honeypot_field", existing?.honeypot_field ?? ""), "honeypot_field", 64);
  if (honeypot_field && !isValidFieldName(honeypot_field)) throw new ValidationError("honeypot_field is not a valid field name", "honeypot_field");

  const originsIn = pick("allowed_origins", existing?.allowed_origins ?? []);
  if (!Array.isArray(originsIn)) throw new ValidationError("allowed_origins must be a list", "allowed_origins");
  if (originsIn.length > 25) throw new ValidationError("At most 25 allowed origins", "allowed_origins");
  const allowed_origins: string[] = [];
  for (const o of originsIn) {
    const n = typeof o === "string" ? normalizeOrigin(o) : null;
    if (!n) throw new ValidationError(`"${String(o)}" is not a valid origin (use https://example.com or https://*.example.com)`, "allowed_origins");
    if (!allowed_origins.includes(n)) allowed_origins.push(n);
  }
  if (mode === "browser" && allowed_origins.length === 0) {
    throw new ValidationError("Website categories need at least one allowed origin", "allowed_origins");
  }

  let turnstile_secret: string | undefined;
  if (b.turnstile_secret !== undefined) {
    const t = str(b.turnstile_secret, "turnstile_secret", 200);
    // The masked value echoed back by the API means "unchanged".
    turnstile_secret = t.startsWith("••••") ? undefined : t;
  }

  const retention = pick("retention_days", existing?.retention_days ?? null);
  const retention_days = retention === null || retention === "" ? null : int(retention, "retention_days", 0, 3650, 0);

  const drop_response = pick("drop_response", existing?.drop_response ?? "accept");
  if (drop_response !== "accept" && drop_response !== "forbid") throw new ValidationError("drop_response must be 'accept' or 'forbid'", "drop_response");

  return {
    drop_response,
    slug,
    name,
    description,
    mode,
    kind,
    forward_rules,
    forward_match,
    status,
    forward_enabled,
    forward_provider,
    forward_to,
    sender_email,
    sender_name,
    subject_template,
    reply_to_field,
    allowed_origins,
    honeypot_field,
    turnstile_secret,
    // Only read when an inbox is made (they become rules). On a change they are ignored: older apps send them back.
    filters: existing ? existing.filters : normalizeFilters(pick("filters", DEFAULT_FILTERS)),
    rate_limit_max: int(pick("rate_limit_max", existing?.rate_limit_max), "rate_limit_max", 1, 100000, mode === "server" ? 60 : 5),
    rate_limit_window: int(pick("rate_limit_window", existing?.rate_limit_window), "rate_limit_window", 10, 86400, 60),
    // A website form keeps a daily cap against floods. A keyed sender (a webhook, a script) has none by default: its key and
    // flood limit already say who may post, and a busy GitHub or Stripe hook would otherwise be turned away mid-day.
    daily_limit: int(pick("daily_limit", existing?.daily_limit), "daily_limit", 0, 1000000, mode === "server" ? 0 : 200),
    retention_days,
  };
}
