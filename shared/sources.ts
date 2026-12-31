// What may post to an inbox, and the categories its posts are filed under.

import type { SigningScheme } from "./types";

/** A website's forms, a service that signs its requests (by how), a program with a key, or one that can only be given an address. */
export const SOURCE_TYPES = ["website", "github", "stripe", "standard", "hmac_sha256", "key", "url"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const SOURCE_LABELS: Record<SourceType, string> = {
  website: "Website form", github: "GitHub", stripe: "Stripe", standard: "Signed webhook", hmac_sha256: "HMAC webhook", key: "API key", url: "Secret address",
};

/** How a source of this type signs, or "" when it doesn't. */
export const schemeOf = (type: SourceType): SigningScheme => (type === "website" || type === "key" || type === "url" ? "" : type);

export interface Source {
  id: string;
  inbox_id: string;
  type: SourceType;
  name: string;
  enabled: boolean;
  /** Websites only. */
  allowed_origins: string[];
  turnstile_enabled: boolean;
  /** Keys only: the start of the one in use. */
  key_prefix: string | null;
  rate_limit_max: number;
  rate_limit_window: number;
  daily_limit: number;
  /** When it last got a post in. */
  last_at: number | null;
  created_at: number;
}

/** The site whose icon stands for a source, or null when it isn't a site: a script or a secret address is nobody's in particular. */
export function siteOf(s: Pick<Source, "type" | "allowed_origins">): string | null {
  if (s.type === "github") return "github.com";
  if (s.type === "stripe") return "stripe.com";
  // `https://*.example.com` is example.com's.
  return s.type === "website" ? (/^https:\/\/(?:\*\.)?([^/:]+)$/.exec(s.allowed_origins[0] ?? "")?.[1] ?? null) : null;
}

export const CATEGORY_COLORS = ["blue", "green", "purple", "orange", "pink", "teal", "yellow", "red", "gray"] as const;
export type CategoryColor = (typeof CATEGORY_COLORS)[number];

export interface Category {
  id: string;
  name: string;
  color: CategoryColor;
  created_at: number;
  /** Unread posts in it, stopping at 1000. */
  unread: number;
}

/** Something the chosen posts have in common, as the condition a rule would look for. */
export interface CommonTrait {
  label: string;
  detail: string;
  condition: { field: string; op: "equals" | "starts_with" | "ends_with" | "exists"; value: string };
  /** Ticked to begin with. */
  suggested: boolean;
}

export interface Similar {
  traits: CommonTrait[];
  /** Other recent posts, and which of the traits (by position) each has. */
  others: { id: string; title: string; has: number[] }[];
}
