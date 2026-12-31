// Types shared between the Worker and the dashboard SPA.

import type { SourceType } from "./sources";

export type InboxMode = "server" | "browser";
export type InboxStatus = "active" | "paused";
/** `received`: accepted and stored. `filtered` / `honeypot`: rejected as spam; kept in the Spam folder for review. */
export type MessageStatus = "received" | "filtered" | "honeypot";
/** What happened when a stored message was forwarded by email. `null` on a message means it wasn't forwarded. */
export type ForwardStatus = "sent" | "failed";

/**
 * What a new inbox can be given to start from. Each setting becomes a check or a spam rule when the inbox is made, and
 * means nothing after that.
 */
export interface Filters {
  /** Fields that must be present and non-empty, otherwise the submission is rejected (422). */
  requiredFields: string[];
  /** Per-field maximum length (characters). Longer values are rejected. */
  maxFieldLength: number;
  /** Max number of links (http/https/www) across all fields. null = unlimited. */
  maxLinks: number | null;
  /** Case-insensitive substrings. Any hit rejects the submission. */
  blockedKeywords: string[];
  /** Reply-To domains that are rejected (e.g. mailinator.com). */
  blockedEmailDomains: string[];
  /** If non-empty, only these Reply-To domains are accepted. */
  allowedEmailDomains: string[];
  /** Visitor IPs that are always rejected. */
  blockedIps: string[];
  /** Require the reply-to field to be present and a valid email address. */
  requireValidReplyTo: boolean;
}

export const DEFAULT_FILTERS: Filters = {
  requiredFields: [],
  maxFieldLength: 5000,
  maxLinks: 3,
  blockedKeywords: [],
  blockedEmailDomains: [],
  allowedEmailDomains: [],
  blockedIps: [],
  requireValidReplyTo: false,
};

/**
 * What an inbox's `filters` reads as: they are rules now. Still in the API's answer, for clients that read it,
 * along with the two settings that used to change messages, switched off.
 */
export const NO_FILTERS: Filters & { allowedFields: string[]; stripHtml: boolean } = {
  ...DEFAULT_FILTERS, maxLinks: null, allowedFields: [], stripHtml: false,
};

/**
 * What an inbox is for. It decides how the dashboard shows it (who a message is "from", what leads the list), never how it
 * behaves: authentication (`mode`), filters and forwarding are separate settings.
 */
export type InboxKind = "form" | "webhook" | "generic";

/** Who sends the email copies. More ways to forward (chat, push) can sit beside these later. */
export type ForwardProvider = "cloudflare" | "resend";

/** The id for an inbox's short address: its short id, or its full one where there is no short one yet. */
export const inboxAddress = (inbox: { slug: string; short?: string | null }): string => inbox.short || inbox.slug;

/**
 * An inbox's full address, `/v1/in/<slug>`, on the same host as `postBase`. Every inbox has it and it works exactly as the short
 * one does; the dashboard shows both, so either can be used.
 */
export const fullInboxUrl = (postBase: string, inbox: { slug: string }): string => `${new URL(postBase).origin}/v1/in/${inbox.slug}`;

/** One inbox: a place where a form, a backend or a webhook delivers messages. Optionally forwards a copy by email. */
export interface Inbox {
  id: string;
  /** The account's one inbox, with sources and categories. Others are from before there was one. */
  one: boolean;
  /** The random id in the full address `/v1/in/<slug>` (and `/v1/send/<slug>`). */
  slug: string;
  /** The id in the short address, `/inbox/<short>`. Both addresses work alike. Null only before the database has been updated. */
  short: string | null;
  name: string;
  description: string;
  status: InboxStatus;
  mode: InboxMode;
  kind: InboxKind;
  /** Signed webhooks. The secret itself is never sent to the dashboard. */
  signing_scheme: SigningScheme;
  signing_configured: boolean;
  /** Email copies are only sent for messages that match. Empty means every message. */
  forward_rules: MatchRule[];
  /** Whether a message has to meet every one of `forward_rules`, or just one of them. */
  forward_match: MatchMode;
  /** Email forwarding is optional. When off, messages only land in this inbox. */
  forward_enabled: boolean;
  /** Which service sends the email copies. */
  forward_provider: ForwardProvider;
  /** The email relay's addresses. While forwarding is on, each gets what `forward_modes` says. */
  forward_to: string[];
  /** Addresses set up differently from the default (every message, switched on). See shared/targets.ts. */
  forward_modes: Record<string, { mode?: "rule_only"; off?: boolean }>;
  /** The address forwarded mail comes from (on a domain onboarded for Email Sending). "" until forwarding is set up. */
  sender_email: string;
  sender_name: string;
  /** Subject of the stored message and of the forwarded email. */
  subject_template: string;
  reply_to_field: string;
  allowed_origins: string[];
  honeypot_field: string;
  /** Never returned in full: "" when unset, "••••" + last 4 chars when set. */
  turnstile_secret: string;
  turnstile_enabled: boolean;
  filters: Filters;
  rate_limit_max: number;
  rate_limit_window: number;
  daily_limit: number;
  retention_days: number | null;
  /** What a sender sees when a drop rule discards its message: the usual success (`accept`), or a 403. */
  drop_response: "accept" | "forbid";
  dropped_count: number;
  created_at: number;
  updated_at: number;
}

export interface InboxWithStats extends Inbox {
  stats: {
    /** Messages in the inbox (spam excluded). Counted only for `GET /inboxes?totals=1`; null otherwise. */
    total: number | null;
    /** This and the three counts after it stop at 1000 (`STAT_CAP`): 1000 means "1000 or more". */
    unread: number;
    /** Filtered + honeypot messages waiting in Spam. */
    spam: number;
    /** Received messages whose email forward failed. */
    forward_failed: number;
    /** Received messages with a relay (email or a destination) that is failing: what `folder=failed` lists. */
    relay_failed: number;
    /** Chat / push destinations, and how many of the enabled ones failed their last delivery. */
    destinations: number;
    destination_failed: number;
    last_at: number | null;
  };
}

/** `send` posts messages into an inbox; `read` lists them (and marks them read) over REST. */
/** send: header key that posts. read: header key that reads. hook: a key that goes in the URL (`?key=`) for senders that can't set headers; it can only post. */
export type KeyScope = "send" | "read" | "hook";
/** One condition on a message's fields ("only when severity is error"). */
export interface MatchRule { field: string; op: "is" | "is_not" | "contains" | "not_contains" | "exists"; value: string }
export type MatchMode = "all" | "any";

/** What happened to a message at one chat / push destination. `held`: its conditions didn't match, so nothing was sent. */
export interface Delivery {
  /** The destination. Missing on messages stored before relays had jobs. */
  relay_id?: string;
  type: DestinationType;
  name: string;
  /** `held`: the relay's conditions didn't match. `pending`: being sent. */
  status: "sent" | "failed" | "held" | "pending";
  error?: string;
  /** When the next automatic retry is due, if one is. */
  retry_at?: number;
}

export type DestinationType = "discord" | "slack" | "telegram" | "ntfy" | "webhook";

/** One attempt to deliver a message: automatically when it arrived, or again by hand. */
export interface DeliveryLog {
  id: string;
  /** The destination, or null for an email copy. */
  target_id: string | null;
  type: DestinationType | "email";
  name: string;
  /** Null when nothing answered (network error, timeout) and for email. */
  status_code: number | null;
  success: boolean;
  /** The start of what came back, or why it failed. */
  response_snippet: string | null;
  attempt_type: "auto" | "replay";
  created_at: number;
}

/** A place a copy of each new message is pushed to (chat or push notifications). The credentials are never sent to the dashboard. */
export interface Destination {
  id: string;
  inbox_id: string;
  type: DestinationType;
  name: string;
  /** Masked, e.g. "Discord · …4821". */
  summary: string;
  enabled: boolean;
  /** `all`: every message unless a rule holds it back. `rule_only`: only what a relay rule sends it. */
  mode: "all" | "rule_only";
  /** Conditions set over the API. Rules made in the dashboard are `inbox_rules`. */
  rules: MatchRule[];
  last_status: "ok" | "failed" | null;
  last_error: string | null;
  last_at: number | null;
  created_at: number;
}

/** How a server inbox verifies signed webhooks: none, GitHub, Standard Webhooks, Stripe, or a plain HMAC-SHA256 of the body. */
export type SigningScheme = "" | "github" | "standard" | "stripe" | "hmac_sha256";

/** A key an AI agent sets the inbox up with. */
export interface AgentKey {
  id: string;
  name: string;
  prefix: string;
  created_at: number;
  last_used_at: number | null;
}

export interface ApiKey {
  id: string;
  inbox_id: string;
  name: string;
  scope: KeyScope;
  /** The source it belongs to; none for a read key. */
  source_id: string | null;
  prefix: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface MessageRecord {
  id: string;
  inbox_id: string;
  inbox_name?: string;
  inbox_kind?: InboxKind;
  inbox_slug?: string;
  /** Which source let it in, and the categories it is in. */
  source_id: string | null;
  source_type: SourceType | null;
  categories: string[];
  status: MessageStatus;
  is_test: boolean;
  read: boolean;
  starred: boolean;
  archived: boolean;
  /** In Trash: kept 30 days, then deleted. `trashed_at` is when it went there. */
  trashed: boolean;
  trashed_at: number | null;
  /** Selected request headers. Only on a single opened message. */
  headers?: Record<string, string>;
  /** Why a spam message was rejected. */
  error_code: string | null;
  error_message: string | null;
  subject: string;
  reply_to: string | null;
  payload: [string, string][];
  forward_status: ForwardStatus | null;
  forward_to: string[];
  forward_error_code: string | null;
  forward_error_message: string | null;
  /** Email forwarding was on, but the message didn't match the inbox's conditions. */
  forward_held: boolean;
  /** When the next automatic retry of the email is due, if one is. */
  forward_retry_at?: number | null;
  /** Chat / push destinations this message was offered to, as they were named at the time. */
  deliveries: Delivery[];
  email_id: string | null;
  visitor_hash: string | null;
  country: string | null;
  origin: string | null;
  user_agent: string | null;
  auth_via: string | null;
  /** How the body was sent ("json", "form" or "text") and the sender's event header ("github:issues"). Null on older messages. */
  content_type: string | null;
  event: string | null;
  duration_ms: number | null;
  created_at: number;
}


/** With accounts: the signed-in account's plan. A null limit means none. */
export interface PlanUsage {
  name: string;
  inboxes_limit: number | null;
  messages_limit: number | null;
  messages_used: number;
  /** Messages kept past the allowance, out of sight until the service releases them (`held`, Extension.allowance). */
  messages_held?: number;
  /**
   * Where new messages are turned away, counting those used and held, when the service holds some past `messages_limit`.
   * Absent: at `messages_limit`.
   */
  messages_cutoff?: number | null;
  retention_limit_days: number | null;
  /** When the message allowance starts again (ms): the account's own cycle, not a calendar month. Absent when the service doesn't say. */
  resets_at?: number | null;
}

export interface SessionInfo {
  /** `setup`: no password has been chosen yet, so the first-launch setup page is shown. `accounts`: many people, each with their own account (an extension). */
  mode: "password" | "access" | "setup" | "accounts";
  /** Whatever the extension sends to its signed-out pages. */
  extension?: Record<string, unknown>;
  name?: string;
  authenticated: boolean;
  email?: string;
  /** Setup only: the ADMIN_PASSWORD secret is set but too weak to be used. */
  admin_password_ignored?: boolean;
  version: string;
}

export interface InstanceInfo {
  auth_mode: "password" | "access" | "accounts";
  /** Password sign-in only: whether the ADMIN_PASSWORD secret also works, or is set but too weak to. */
  admin_password?: "set" | "ignored" | null;
  /** With accounts only. */
  usage?: PlanUsage;
  /** With accounts: why this one can only be looked at, when that is so. */
  read_only?: string;
  /** With accounts: why messages can't be exported, when the account may not. */
  export_refused?: string;
  /** With accounts: what else the plan leaves out, each with why ("signing", "relay:slack"). */
  refused?: Record<string, string>;
  /** Where large messages go, and how large one may be. `r2_available`: self-hosted with a bucket bound. */
  storage: { r2_available: boolean; r2_enabled: boolean; max_message_bytes: number; max_signed_bytes: number };
  base_url: string;
  /** Whether "Sign out everywhere" can be offered. */
  sign_out_everywhere: boolean;
  /** Where inboxes take messages: an inbox's address is this, a slash and its id. */
  post_base: string;
  default_retention_days: number;
  /** `managed`: with accounts, email goes out through the service's own relay, so there are no providers or domains to set up. */
  email: { managed: boolean; /** With `managed`: the address email goes out from. */ from?: string };
  /** Whether a domain has been written down to send from with Cloudflare. */
  cloudflare: { configured: boolean };
  /** `url`: where the key is used, when it is a server other than Resend. */
  resend: { configured: boolean; unreadable: boolean; source: "env" | "dashboard" | null; url: string | null };
  /** How many categories there are. What a plan calls an inbox, and `inboxes_limit` limits, is a category now. */
  inboxes: number;
}

export interface AnalyticsPoint {
  /** ISO date (YYYY-MM-DD) or ISO hour (YYYY-MM-DDTHH:00) in UTC. */
  bucket: string;
  received: number;
  filtered: number;
  honeypot: number;
  /** Messages of this bucket whose email copy was sent. */
  forwarded: number;
}

export interface Analytics {
  range: string;
  granularity: "hour" | "day";
  totals: { total: number; received: number; filtered: number; honeypot: number; forwarded: number; forward_failed: number };
  series: AnalyticsPoint[];
  by_inbox: { inbox_id: string; name: string; slug: string; received: number; filtered: number; honeypot: number; relay_sent: number; relay_total: number }[];
  by_category: { id: string; name: string; color: string; count: number }[];
  by_source: { id: string; name: string; type: SourceType; received: number; blocked: number }[];
  top_origins: { origin: string; count: number }[];
  top_countries: { country: string; count: number }[];
  errors: { code: string; count: number }[];
  /** The period before this one, of the same length, for "up or down". */
  previous: { total: number; received: number; blocked: number; visitors: number; relay_sent: number; relay_total: number; p95_ms: number | null };
  /** `unique` visitor ids seen; `messages` is how many messages carried one (the rest, such as webhooks, have none). */
  visitors: { unique: number; messages: number };
  latency: { p50_ms: number | null; p95_ms: number | null };
  /** Every send to a destination in the period. `total` is these three added up. */
  relays: { sent: number; failed: number; waiting: number };
  relay_health: RelayHealth[];
  /** What failed most: one row per error and relay. */
  relay_failures: { code: string; relay_id: string; type: string; name: string; count: number }[];
  /** Messages by weekday (Monday first) and hour, UTC. */
  heatmap: number[][];
  /** Received messages by how they were posted, with the average body size in bytes. */
  formats: { format: "json" | "form" | "text"; count: number; avg_size: number | null }[];
  /** How senders proved themselves (`auth_via`). */
  auth: { via: string; count: number }[];
  /** Browsers and clients, from the user agent. */
  agents: { name: string; count: number }[];
  /** Messages in Trash now, whatever the period. */
  trash: number;
}

export interface RelayHealth { relay_id: string; type: string; name: string; sent: number; failed: number; waiting: number }

/** An address email copies may go to. Whether it works is found out per provider, by sending to it from one of its domains. */
export interface DestinationAddress {
  id: string;
  email: string;
  created: string | null;
  /** Tested if any provider has delivered to it; otherwise the first failure. */
  test: TestState;
  /** What each provider that has been tried made of it. */
  tests: Partial<Record<ForwardProvider, TestState>>;
}

/**
 * An address of an account's, for choosing as a relay. `usable`: email can be sent to it now; `note` says why not. `off`: the account
 * has switched the address off for every inbox (its choice, not a fault), which an inbox that has it says.
 */
export interface EmailChoice { email: string; usable: boolean; note: string; off?: boolean }

/** One inbox's share of what went through a domain or an address. */
export interface SenderStatsInbox {
  id: string;
  name: string;
  /** Whether it is sending email copies at all right now. */
  forwarding: boolean;
  sent: number;
  failed: number;
  last_at: number | null;
}

/** What a sending domain or an address has done, worked out from the messages stored. Counts are emails, not recipients. */
export interface SenderStats {
  sent: number;
  failed: number;
  sent_30d: number;
  last_sent_at: number | null;
  last_failure: { at: number; code: string | null; message: string } | null;
  inboxes: SenderStatsInbox[];
}

/** Why a test send failed, in terms of what to do about it. */
export interface TestFailure {
  kind: "not_owned" | "not_onboarded" | "not_ready" | "email_unverified" | "domain_unverified" | "limit" | "refused" | "other";
  message: string;
  /** A page in the Cloudflare dashboard that fixes it: Email Sending (onboard a domain) or Email Routing (verify an address). */
  link: "onboard" | "verify_email" | "resend_domains" | null;
  at: number;
}

/** Only a domain or address that has had a test email delivered may be used by an inbox. */
export interface TestState {
  status: "tested" | "pending";
  at: number | null;
  failure?: TestFailure;
}

/** One DNS record Cloudflare Email Sending expects on a domain, and what is there. */
export interface DnsRecordCheck {
  record: "SPF" | "DKIM" | "DMARC";
  type: "TXT";
  name: string;
  expected: string;
  found: string | null;
  /** `unknown`: the lookup itself failed. A missing DMARC record never stops sending. */
  status: "ok" | "missing" | "wrong" | "unknown";
  required: boolean;
}

export interface DnsCheck {
  checked_at: number;
  /** `ready`: the records mail needs are there. `pending`: some are missing. `unknown`: DNS couldn't be asked. */
  state: "ready" | "pending" | "unknown";
  records: DnsRecordCheck[];
}

export interface SendingDomain {
  name: string;
  provider: ForwardProvider;
  /** `listed`: the provider says it has it (Resend, with a key that can list). `added`: written down in settings. */
  source: "listed" | "added";
  /** Its DNS records were found (Cloudflare), or the provider says it is verified (Resend). */
  enabled: boolean;
  /** Only for a Cloudflare domain written down in settings. */
  dns?: DnsCheck;
  test: TestState;
}

export const RESERVED_FIELDS = ["cf-turnstile-response", "_redirect"] as const;

/** A sending domain in the connected Resend account. `verified` means Resend will send from it. */
export interface ResendDomain {
  name: string;
  status: string;
  verified: boolean;
}
