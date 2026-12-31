// A request as rules see it (shared/rules.ts). Built the same way for one arriving now and for a stored one being tested.

import { asText, type Envelope } from "../shared/rules";
import { parseEntries } from "./payload";
import { unwrapGithub } from "./view";
import type { Received } from "./stored";

/** Top-level pairs as an object. A name repeated in a form (checkboxes) is joined, as the message shows it. */
export function bodyFrom(entries: [string, unknown][]): Record<string, unknown> {
  const seen = new Map<string, unknown>();
  for (const [key, value] of entries) seen.set(key, seen.has(key) ? `${String(seen.get(key))}, ${String(value)}` : value);
  return Object.fromEntries(seen);
}

/** Fields that are for PostSink, not part of the message. */
const CONTROL = ["cf-turnstile-response", "_redirect"];
const LINK = /\b(?:https?:\/\/|www\.)\S+/gi;

export interface Arrival {
  entries: [string, unknown][];
  bytes: Uint8Array;
  headers: Record<string, string>;
  country: string | null;
  /** Null for a stored message: an address is never saved. */
  ip: string | null;
  auth: string | null;
  /** The spam trap field, which is a control field too: it has a rule of its own. */
  trap: string;
  visitor?: string | null;
  source?: string | null;
  categories?: string[];
}

export function envelopeFrom(o: Arrival): Envelope {
  const body = bodyFrom(o.entries);
  const hidden = new Set([...CONTROL, o.trap.toLowerCase()]);
  let own: string[] | undefined;
  let text: string | undefined;
  // Worked out only if a rule reads them: a body can be a megabyte or two.
  const fields = () => (own ??= Object.entries(body).filter(([key]) => !hidden.has(key.toLowerCase())).map(([, value]) => asText(value)));
  return {
    header: o.headers,
    body,
    get fields() {
      return fields();
    },
    meta: {
      content_type: (o.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase(),
      size_bytes: o.bytes.length,
      country: o.country,
      ip: o.ip,
      auth: o.auth,
      visitor: o.visitor ?? null,
      source: o.source || null,
      get links() {
        return fields().join("\n").match(LINK)?.length ?? 0;
      },
    },
    ...(o.categories ? { categories: o.categories } : {}),
    get raw() {
      return (text ??= new TextDecoder().decode(o.bytes));
    },
  };
}

/** From a stored request. A body that can't be read as its content type has no `body.*`, only `raw`. */
export async function storedEnvelope(received: Received, authVia: string | null, country: string | null, trap: string, more: Pick<Arrival, "visitor" | "source" | "categories"> = {}): Promise<Envelope> {
  const { bytes, contentType } = unwrapGithub(received, authVia);
  let entries: [string, unknown][] = [];
  try {
    entries = (await parseEntries(bytes, contentType)).entries;
  } catch { /* raw only */ }
  return envelopeFrom({ entries, bytes: received.bytes, headers: received.headers, country, ip: null, auth: authVia, trap, ...more });
}
