// "Categorize similar": what a few chosen posts have in common, as conditions a rule can look for. The account ticks the ones
// that matter, and sees which other recent posts have them too.

import type { Env } from "./env";
import type { InternalInbox } from "./inboxes";
import { storedMessages, type StoredMessage } from "./rules";
import { listSources } from "./sources";
import { SOURCE_FIELD, asText, holds, type Condition } from "../shared/rules";
import type { CommonTrait, Similar } from "../shared/sources";

/** Other posts looked at, for showing what else would match. */
const OTHERS = 60;
const MAX_TRAITS = 8;
const MAX_LENGTH = 120;

/** Headers in which a service says what kind of event this is. */
const EVENT_HEADER = /^x-[a-z0-9-]*(event|topic|action|type)(-[a-z]+)?$/;
/** Body fields that usually say what kind of thing a post is, or who it is from. */
const KIND_FIELD = /^(type|event|event_type|action|kind|category|form|form_name|form_id|subject|topic|status|source|project|service|product|plan|department|reason)$/i;
const SENDER_FIELD = /^(e-?mail|from|reply_to|company|domain)$/i;
/** Anyone can have an address here, so sharing one says nothing. */
const FREE_MAIL = /@(gmail|googlemail|yahoo|outlook|hotmail|live|msn|icloud|me|aol|proton|protonmail|pm|gmx|mail|yandex|zoho)\./i;

const same = (values: (string | undefined)[]): string | null => {
  const first = values[0]?.trim();
  return first && first.length <= MAX_LENGTH && !first.includes("\n") && values.every((v) => v?.trim().toLowerCase() === first.toLowerCase()) ? first : null;
};

/** The fields of a body that hold one plain value, by path, two levels into what is nested. */
function plain(node: Record<string, unknown>, prefix = "", depth = 0, out: [string, string][] = []): [string, string][] {
  for (const [key, value] of Object.entries(node)) {
    if (out.length >= 200) break;
    if (value && typeof value === "object") {
      if (!Array.isArray(value) && depth < 2) plain(value as Record<string, unknown>, `${prefix}${key}.`, depth + 1, out);
    } else if (typeof value !== "boolean") out.push([prefix + key, asText(value)]);
  }
  return out;
}

const readable = (path: string) => path.split(".").map((p) => p.replace(/[_-]+/g, " ")).join(" › ");

/** What all of these have in common, what tells most first. */
function traitsOf(chosen: StoredMessage[], sourceName: (id: string) => string | undefined): CommonTrait[] {
  const [first] = chosen;
  const out: CommonTrait[] = [];
  const add = (label: string, detail: string, field: string, op: CommonTrait["condition"]["op"], value: string) => out.push({ label, detail, condition: { field, op, value }, suggested: false });
  const every = (read: (m: StoredMessage) => string | undefined) => same(chosen.map(read));

  const source = every((m) => m.source_id ?? undefined);
  const named = source && sourceName(source);
  if (source && named) add("Source", named, SOURCE_FIELD, "equals", source);
  for (const name of Object.keys(first.envelope.header).filter((h) => EVENT_HEADER.test(h))) {
    const value = every((m) => m.envelope.header[name]);
    if (value) add(/event|topic/.test(name) ? "Event" : name, value, `header.${name}`, "equals", value);
  }
  const fields = plain(first.envelope.body);
  const shared = fields.flatMap(([path, value]) => (value.trim() && every((m) => plainValue(m, path)) !== null ? [[path, value.trim()] as const] : []));
  const last = (path: string) => path.split(".").at(-1)!;
  for (const [path, value] of shared) if (KIND_FIELD.test(last(path))) add(readable(path), value, `body.${path}`, "equals", value);
  const origin = every((m) => m.envelope.header.origin);
  if (origin) add("Website", origin.replace(/^https?:\/\//, ""), "header.origin", "equals", origin);
  for (const [path, value] of shared) if (SENDER_FIELD.test(last(path))) add(readable(path), value, `body.${path}`, "equals", value);
  // Different people at one company.
  for (const [path, value] of fields) {
    const domain = /^[^@\s]+(@[^@\s]+\.[^@\s]+)$/.exec(value.trim())?.[1].toLowerCase();
    if (domain && !FREE_MAIL.test(domain) && !shared.some(([p]) => p === path) && chosen.every((m) => plainValue(m, path)?.trim().toLowerCase().endsWith(domain))) add(`${readable(path)} ends with`, domain, `body.${path}`, "ends_with", domain);
  }
  const visitor = every((m) => m.envelope.meta.visitor ?? undefined);
  if (visitor) add("Same IP address", "The same sender each time", "meta.visitor", "equals", visitor);
  const agent = every((m) => m.envelope.header["user-agent"]?.split("/")[0]);
  // A browser's says nothing about who is using it.
  if (agent && !/^mozilla$/i.test(agent)) add("Sent by", agent, "header.user-agent", "starts_with", agent);
  for (const [path, value] of shared) if (!KIND_FIELD.test(last(path)) && !SENDER_FIELD.test(last(path)) && (chosen.length > 1 || value.length <= 40)) add(readable(path), value, `body.${path}`, "equals", value);
  const country = every((m) => m.envelope.meta.country ?? undefined);
  if (country) add("Country", country, "meta.country", "equals", country);
  return out.slice(0, MAX_TRAITS);
}

const plainValue = (m: StoredMessage, path: string): string | undefined => plain(m.envelope.body).find(([p]) => p === path)?.[1];

/** `ids` are messages of the account's. Ones that aren't in this inbox have nothing to compare, and are left out. */
export async function similarTo(env: Env, inbox: InternalInbox, ids: string[]): Promise<Similar> {
  const { messages: chosen } = await storedMessages(env, inbox, ids.length, "id IN (SELECT value FROM json_each(?))", [JSON.stringify(ids)]);
  if (!chosen.length) return { traits: [], others: [] };
  const sources = await listSources(env, inbox.id);
  const traits = traitsOf(chosen, (id) => sources.find((s) => s.id === id)?.name);
  const { messages: rest } = await storedMessages(env, inbox, OTHERS, "id NOT IN (SELECT value FROM json_each(?)) AND status = 'received' AND trashed_at IS NULL", [JSON.stringify(ids)]);
  const others = rest.map((m) => ({ id: m.id, title: m.title, has: traits.flatMap((t, i) => (holds(t.condition as Condition, m.envelope) ? [i] : [])) }));
  // The trait that says most is ticked. So is one that says what kind of post it is, when it tells these apart from others that were left out.
  let left = others;
  for (const [i, t] of traits.entries()) {
    if (i > 0 && !(t.condition.field.startsWith("header.x-") || KIND_FIELD.test(t.condition.field.split(".").at(-1)!))) continue;
    const next = left.filter((o) => o.has.includes(i));
    if (i > 0 && next.length === left.length) continue;
    t.suggested = true;
    left = next;
  }
  return { traits, others };
}
