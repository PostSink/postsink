// The sources of an account's one inbox: who may post to its address, and how each proves itself. Everything about letting a
// sender in is looked up here, for inboxes from before there were sources too: their own settings are read as sources.

import type { Env } from "./env";
import { ownedMessages, type InternalInbox } from "./inboxes";
import { SOURCE_TYPES, schemeOf, type Source, type SourceType } from "../shared/sources";
import type { InboxKind } from "../shared/types";

export const MAX_SOURCES = 50;

/** A source with its secrets as stored (sealed), and what each was sealed for. `id` is "" on one read off an older inbox. */
export type InternalSource = Source & { _turnstile: string; _turnstileContext: string; _secret: string; _secretContext: string };

export interface SourceRow {
  id: string; inbox_id: string; type: string; name: string; enabled: number; allowed_origins: string; turnstile_secret: string; signing_secret: string;
  rate_limit_max: number; rate_limit_window: number; daily_limit: number; last_at: number | null; created_at: number; key_prefix?: string | null;
}

export const sourceSecretContext = (id: string) => `source-signing:${id}`;
export const sourceTurnstileContext = (id: string) => `source-turnstile:${id}`;

const origins = (json: string): string[] => {
  try { return JSON.parse(json) as string[]; } catch { return []; }
};

export function rowToSource(r: SourceRow): InternalSource {
  return {
    id: r.id, inbox_id: r.inbox_id, type: SOURCE_TYPES.find((t) => t === r.type) ?? "key", name: r.name, enabled: !!r.enabled,
    allowed_origins: origins(r.allowed_origins), turnstile_enabled: !!r.turnstile_secret, key_prefix: r.key_prefix ?? null,
    rate_limit_max: r.rate_limit_max, rate_limit_window: r.rate_limit_window, daily_limit: r.daily_limit, last_at: r.last_at, created_at: r.created_at,
    _turnstile: r.turnstile_secret, _turnstileContext: sourceTurnstileContext(r.id), _secret: r.signing_secret, _secretContext: sourceSecretContext(r.id),
  };
}

/** Without the secrets, for the dashboard. */
export function publicSource(s: InternalSource): Source {
  const { _turnstile, _turnstileContext, _secret, _secretContext, ...rest } = s;
  void _turnstile; void _turnstileContext; void _secret; void _secretContext;
  return rest;
}

const KEY_PREFIX = "(SELECT k.prefix FROM api_keys k WHERE k.source_id = s.id AND k.revoked_at IS NULL ORDER BY k.created_at DESC LIMIT 1) AS key_prefix";

export async function listSources(env: Env, inboxId: string): Promise<InternalSource[]> {
  return (await env.DB.prepare(`SELECT s.*, ${KEY_PREFIX} FROM sources s WHERE s.inbox_id = ? ORDER BY s.created_at, s.rowid`).bind(inboxId).all<SourceRow>()).results.map(rowToSource);
}

/** All of the account's sources by id, for reading its messages. */
export async function ownSources(env: Env): Promise<Map<string, InternalSource>> {
  const mine = ownedMessages(env, "s.inbox_id");
  const rows = (await env.DB.prepare(`SELECT s.*, ${KEY_PREFIX} FROM sources s WHERE ${mine.sql}`).bind(...mine.args).all<SourceRow>()).results;
  return new Map(rows.map((r) => [r.id, rowToSource(r)]));
}

/** What an inbox from before sources let in, as sources. They share its limits and have no id of their own. */
export function sourcesOfOlder(inbox: InternalInbox): InternalSource[] {
  const as = (type: SourceType): InternalSource => ({
    id: "", inbox_id: inbox.id, type, name: inbox.name, enabled: true, allowed_origins: inbox.allowed_origins, turnstile_enabled: inbox.turnstile_enabled, key_prefix: null,
    rate_limit_max: inbox.rate_limit_max, rate_limit_window: inbox.rate_limit_window, daily_limit: inbox.daily_limit, last_at: null, created_at: inbox.created_at,
    _turnstile: inbox._turnstile_secret, _turnstileContext: `turnstile:${inbox.id}`, _secret: inbox._signing_secret, _secretContext: `signing:${inbox.id}`,
  });
  if (inbox.mode === "browser") return [as("website")];
  return [...(inbox.signing_scheme ? [as(inbox.signing_scheme)] : []), as("key"), as("url")];
}

const kindOf = (type: SourceType): InboxKind => (type === "website" ? "form" : type === "key" ? "generic" : "webhook");

/**
 * The inbox as a message from this source sees it: named after the source (a subject says who it is from) and with the spam trap
 * only for websites, so a webhook's own field of that name is shown and kept. An older inbox is as it is.
 */
export function asSource<T extends Pick<InternalInbox, "one" | "name" | "kind" | "honeypot_field">>(inbox: T, source: Pick<Source, "type" | "name"> | null | undefined, authVia: string | null): T {
  if (!inbox.one) return inbox;
  return {
    ...inbox, name: source?.name ?? inbox.name, kind: source ? kindOf(source.type) : authVia === "origin" ? "form" : authVia === "api_key" ? "generic" : "webhook",
    honeypot_field: authVia === "origin" ? inbox.honeypot_field : "",
  };
}

/** The write that records that a source just got something in, or null when what's recorded is recent enough. */
export function sourceSeen(env: Env, s: InternalSource): D1PreparedStatement | null {
  const now = Date.now();
  if (!s.id || (s.last_at !== null && now - s.last_at < 15 * 60_000)) return null;
  return env.DB.prepare("UPDATE sources SET last_at = ? WHERE id = ?").bind(now, s.id);
}

/** A source's defaults: a form is posted to by strangers, so it is held to less than a sender that has proved who it is. */
export const limitsOfType = (type: SourceType) => (type === "website" ? { rate_limit_max: 5, rate_limit_window: 60, daily_limit: 200 } : { rate_limit_max: 60, rate_limit_window: 60, daily_limit: 0 });

export const signs = (s: Pick<Source, "type">) => schemeOf(s.type) !== "";
