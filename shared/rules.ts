// An inbox's rules, and how they are read. Every request is looked at the same way, whatever sent it:
//   header.*  HTTP headers, by lowercase name
//   body.*    the fields of a JSON or form body, nested ones by dots (body.repository.name); `body.*` itself is any field
//   meta.*    content_type, size_bytes, country, links (how many web addresses the fields hold), ip, auth, visitor (a one-way mark of
//             the sender's address, so "the same visitor" can be told without keeping it), source (which source let it in), category
//             (the categories it was filed under, so only a relay rule can ask)
//   raw       the body as text
// A field a message doesn't have matches nothing but "does not exist" and "is missing or empty", so a rule written for a
// form never catches a webhook. Rules only look: nothing in a message is ever changed.

import { isEmail } from "./email";

/** In the order they run. */
export const RULE_STAGES = ["drop", "check", "categorize", "relay"] as const;
export type RuleStage = (typeof RULE_STAGES)[number];

export const RULE_OPS = ["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with", "not_ends_with", "exists", "not_exists", "blank", "not_email", "longer_than", "gt", "lt"] as const;
export type RuleOp = (typeof RULE_OPS)[number];

export const OP_LABELS: Record<RuleOp, string> = {
  equals: "equals", not_equals: "does not equal", contains: "contains", not_contains: "does not contain", starts_with: "starts with", ends_with: "ends with",
  not_ends_with: "does not end with", exists: "exists", not_exists: "does not exist", blank: "is missing or empty", not_email: "is not an email address",
  longer_than: "is longer than", gt: "is greater than", lt: "is less than",
};

export interface Condition { field: string; op: RuleOp; value: string }

/** A relay target's id: an email address as `email:<address>`, or a destination's id. */
export type RuleAction =
  | { type: "drop" }
  /** Turned away, with this said to the sender. */
  | { type: "reject"; message: string }
  | { type: "spam" }
  | { type: "archive" }
  /** Filed under these categories. Unlike spam and archive, every rule that matches applies. */
  | { type: "label"; category_ids: string[] }
  | { type: "route_to"; target_ids: string[] }
  | { type: "suppress"; target_ids: string[]; all?: boolean };

/**
 * How a rule's conditions combine. `everything` has no conditions: every message that reaches the rule (from the sources it is
 * limited to) matches. Only a relay rule and one that puts messages in a category may say so; any other would discard, turn away or
 * file away all mail.
 */
export type MatchType = "all" | "any" | "everything";

export interface Rule {
  id: string;
  inbox_id: string;
  stage: RuleStage;
  name: string;
  enabled: boolean;
  match_type: MatchType;
  conditions: Condition[];
  action: RuleAction;
  /** The sources it applies to; none means all of them. */
  source_ids: string[];
  hit_count: number;
  created_at: number;
}

export const MAX_CONDITIONS = 10;
export const MAX_RULES_PER_STAGE = 50;
export const MAX_VALUE = 200;
/** A list value, one per line, meaning any of them. */
export const MAX_LINES = 500;
export const MAX_LIST = 60_000;
export const MAX_PATH = 200;
export const MAX_MESSAGE = 200;
export const ANY_FIELD = "body.*";
/** Holds category ids, any number of them. */
export const CATEGORY_FIELD = "meta.category";
/** Holds one source id. */
export const SOURCE_FIELD = "meta.source";

export const valued = (op: RuleOp): boolean => op !== "exists" && op !== "not_exists" && op !== "blank" && op !== "not_email";
export const numeric = (op: RuleOp): boolean => op === "gt" || op === "lt" || op === "longer_than";
export const takesList = (op: RuleOp): boolean => valued(op) && !numeric(op);
/** Held by every value, not just one: "any field does not contain x" would be true of nearly everything. */
const NEGATED: ReadonlySet<RuleOp> = new Set(["not_equals", "not_contains", "not_ends_with"]);

const PATH = /^(raw|(header|body|meta)\..+)$/;

/** What stops a condition from being used, as a sentence, or null. */
export function conditionProblem(c: Condition): string | null {
  const field = c.field.trim();
  if (!field) return "Choose a field.";
  if (field.length > MAX_PATH || !PATH.test(field)) return `"${field}" isn't a field. Start with body., header. or meta., or use raw.`;
  if (!RULE_OPS.includes(c.op)) return "Choose how to compare.";
  if (!valued(c.op)) return null;
  if (takesList(c.op)) {
    const lines = c.value.split("\n");
    if (lines.length > MAX_LINES || c.value.length > MAX_LIST) return `That is too long a list: at most ${MAX_LINES} lines.`;
    if (lines.some((line) => line.length > MAX_VALUE)) return `A value can be at most ${MAX_VALUE} characters.`;
  } else if (number(c.value) === null) return `Give a number for ${field}.`;
  // "equals" and "does not equal" may compare with nothing; the others would match everything.
  if (!c.value.trim() && c.op !== "equals" && c.op !== "not_equals") return `Give a value for ${field}.`;
  return null;
}

export interface Envelope {
  header: Record<string, string>;
  body: Record<string, unknown>;
  /** The message's own fields as text, which is what `body.*` reads. PostSink's control fields aren't among them. */
  fields: string[];
  meta: { content_type: string; size_bytes: number; country: string | null; links: number; ip: string | null; auth: string | null; visitor?: string | null; source?: string | null };
  /** The categories it is in, by id. */
  categories?: string[];
  raw: string;
}

const own = (o: object, key: string): string | undefined => {
  if (Object.prototype.hasOwnProperty.call(o, key)) return key;
  const lower = key.toLowerCase();
  return Object.keys(o).find((k) => k.toLowerCase() === lower);
};

/** Follows a dotted path. A key that itself holds dots ("user.name" in a form) is tried whole first. */
function dig(node: unknown, path: string): { found: boolean; value?: unknown } {
  if (!node || typeof node !== "object") return { found: false };
  if (Array.isArray(node)) {
    const [head, ...rest] = path.split(".");
    if (!/^\d+$/.test(head) || Number(head) >= node.length) return { found: false };
    return rest.length ? dig(node[Number(head)], rest.join(".")) : { found: true, value: node[Number(head)] };
  }
  const object = node as Record<string, unknown>;
  const whole = own(object, path);
  if (whole !== undefined) return { found: true, value: object[whole] };
  for (let i = path.indexOf("."); i > 0; i = path.indexOf(".", i + 1)) {
    const head = own(object, path.slice(0, i));
    if (head === undefined) continue;
    const deeper = dig(object[head], path.slice(i + 1));
    if (deeper.found) return deeper;
  }
  return { found: false };
}

/** A value as the text it is compared (and shown) as. */
export function asText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v !== "object") return String(v);
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object")) return v.map(asText).join(", ");
  return JSON.stringify(v, null, 2);
}

/** The value at a field path, or undefined when the message doesn't have it. */
export function readField(env: Envelope, field: string): string | undefined {
  const path = field.trim();
  if (path === "raw") return env.raw;
  const dot = path.indexOf(".");
  const [prefix, rest] = [path.slice(0, dot), path.slice(dot + 1)];
  if (prefix === "header") {
    const name = rest.toLowerCase();
    return Object.prototype.hasOwnProperty.call(env.header, name) ? env.header[name] : undefined;
  }
  if (path === CATEGORY_FIELD) return env.categories?.length ? env.categories.join(", ") : undefined;
  if (prefix === "meta") {
    const value = Object.prototype.hasOwnProperty.call(env.meta, rest) ? env.meta[rest as keyof Envelope["meta"]] : null;
    return value === null || value === undefined ? undefined : String(value);
  }
  if (prefix !== "body") return undefined;
  const at = dig(env.body, rest);
  return at.found ? asText(at.value) : undefined;
}

function number(v: string): number | null {
  const n = v.trim() === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Text is compared ignoring capitals and the space around it. */
export function holds(c: Condition, env: Envelope): boolean {
  const field = c.field.trim();
  const one = field === ANY_FIELD || field === CATEGORY_FIELD ? undefined : readField(env, field);
  const found = field === ANY_FIELD ? env.fields : field === CATEGORY_FIELD ? (env.categories ?? []) : one === undefined ? [] : [one];
  if (c.op === "exists") return found.length > 0;
  if (c.op === "not_exists") return found.length === 0;
  if (c.op === "blank") return found.every((v) => !v.trim());
  // In no category is a plain answer to "isn't in this one", unlike a field that isn't there.
  if (!found.length) return field === CATEGORY_FIELD && NEGATED.has(c.op);
  const lines = c.value.split("\n").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const wanted = lines.length ? lines : [""];
  const limit = number(c.value);
  const test = (text: string): boolean => {
    const v = text.trim().toLowerCase();
    switch (c.op) {
      case "equals": return wanted.includes(v);
      case "not_equals": return !wanted.includes(v);
      case "contains": return wanted.some((w) => v.includes(w));
      case "not_contains": return !wanted.some((w) => v.includes(w));
      case "starts_with": return wanted.some((w) => v.startsWith(w));
      case "ends_with": return wanted.some((w) => v.endsWith(w));
      case "not_ends_with": return !wanted.some((w) => v.endsWith(w));
      case "not_email": return v !== "" && !isEmail(v);
      case "longer_than": return limit !== null && text.trim().length > limit;
      case "gt": case "lt": {
        const n = number(text);
        return n !== null && limit !== null && (c.op === "gt" ? n > limit : n < limit);
      }
      default: return false;
    }
  };
  return NEGATED.has(c.op) ? found.every(test) : found.some(test);
}

/** Whether a rule is for messages from this source. */
export const appliesTo = (rule: Pick<Rule, "source_ids">, sourceId: string | null | undefined): boolean => !rule.source_ids.length || (!!sourceId && rule.source_ids.includes(sourceId));

/** A rule with no conditions matches nothing, unless it says so: it would otherwise catch every message by accident. */
export function matches(rule: Pick<Rule, "match_type" | "conditions">, env: Envelope): boolean {
  if (rule.match_type === "everything") return true;
  if (!rule.conditions.length) return false;
  return rule.match_type === "any" ? rule.conditions.some((c) => holds(c, env)) : rule.conditions.every((c) => holds(c, env));
}

// ---- trying a draft on stored messages ----------------------------------------------------------

export interface TestResult {
  id: string;
  title: string;
  created_at: number;
  /** Null when it can't be told: no complete condition yet, or one reads a header that isn't saved. */
  match: boolean | null;
  why: string;
}

export interface RuleTest {
  results: TestResult[];
  /** Field paths seen in those messages, each with a value, for choosing one. */
  fields: { path: string; sample: string }[];
  /** Conditions that read a header which is never stored (a token, a cookie), so stored messages can't answer them. */
  unsaved: string[];
}
