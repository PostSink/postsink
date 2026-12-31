// An inbox's rules in the database: reading them, checking what someone typed, and testing a draft on recent messages.
// Four stages, in order: drop (never saved), check (turned away, told why), categorize (put in categories; or saved as spam or
// archived, and not relayed), relay (who gets it). How a sender gets in at all (keys, signatures, websites) is settled before any of them.

import { HELD } from "./spam-status";
import type { Env } from "./env";
import {
  ANY_FIELD, CATEGORY_FIELD, SOURCE_FIELD, MAX_CONDITIONS, MAX_MESSAGE, RULE_STAGES, conditionProblem, holds, matches, readField, valued, asText, appliesTo,
  type Condition, type Envelope, type MatchType, type Rule, type RuleAction, type RuleStage, type RuleTest, type TestResult,
} from "../shared/rules";
import { uuid } from "./crypto";
import { ValidationError, type InternalInbox } from "./inboxes";
import { asSource, listSources } from "./sources";
import { categoriesOf } from "./categories";
import { isValidFieldName } from "./payload";
import { storedEnvelope } from "./envelope";
import { isKeptHeader } from "./stored";
import { pageThatFits, receivedOf, viewOf, SOURCE_COLUMNS, type SourceRow, type ViewInbox } from "./view";
import { noticeFrom } from "./destinations";

interface RuleRow {
  id: string; inbox_id: string; stage: string; name: string; enabled: number; priority: number;
  match_type: string; conditions_json: string; action_json: string; source_ids: string; hit_count: number; created_at: number;
}

function rowToRule(r: RuleRow): Rule | null {
  try {
    const action = JSON.parse(r.action_json) as RuleAction;
    return {
      id: r.id, inbox_id: r.inbox_id, stage: r.stage as RuleStage, name: r.name, enabled: !!r.enabled,
      // Only these can match everything; a row of another kind that says so by hand matches nothing.
      match_type: r.match_type === "any" ? "any" : r.match_type === "everything" && (r.stage === "relay" || action.type === "label") ? "everything" : "all",
      conditions: JSON.parse(r.conditions_json) as Condition[],
      action, source_ids: JSON.parse(r.source_ids ?? "[]") as string[],
      hit_count: r.hit_count, created_at: r.created_at,
    };
  } catch {
    return null; // touched by hand and unreadable: it does nothing
  }
}

/** An inbox's rules in the order they are checked. */
export async function listRules(env: Env, inboxId: string, enabledOnly = false): Promise<Rule[]> {
  const rows = (await env.DB.prepare(`SELECT * FROM inbox_rules WHERE inbox_id = ?${enabledOnly ? " AND enabled = 1" : ""} ORDER BY stage, priority, created_at, rowid`)
    .bind(inboxId).all<RuleRow>()).results;
  return rows.map(rowToRule).filter((r): r is Rule => r !== null);
}

export const ofStage = (rules: Rule[], stage: RuleStage) => rules.filter((r) => r.stage === stage);
export const firstMatch = (rules: Rule[], stage: RuleStage, envelope: Envelope) => ofStage(rules, stage).find((r) => matches(r, envelope));
export const allMatches = (rules: Rule[], stage: RuleStage, envelope: Envelope) => ofStage(rules, stage).filter((r) => matches(r, envelope));

/** Whether a rule needs to know who sent a message, so it has to wait until that is settled. */
export const asksWho = (r: Rule): boolean => r.source_ids.length > 0 || r.conditions.some((c) => /^meta\.(auth|source)$/.test(c.field.trim()));
/** The categories these rules file a message under. */
export const labelsOf = (rules: Rule[]): string[] => [...new Set(rules.flatMap((r) => (r.action.type === "label" ? r.action.category_ids : [])))];
const sorts = (r: Rule) => r.action.type === "spam" || r.action.type === "archive";
/** The first spam or archive rule that matches, and every one that puts the message in a category. */
export function sorting(rules: Rule[], envelope: Envelope): { sort: Rule | undefined; labels: Rule[] } {
  const stage = ofStage(rules, "categorize");
  return { sort: stage.find((r) => sorts(r) && matches(r, envelope)), labels: stage.filter((r) => !sorts(r) && matches(r, envelope)) };
}

/** The error code a sender gets from a check, by what it was looking for. */
export function checkCode(rule: Pick<Rule, "conditions">): string {
  switch (rule.conditions[0]?.op) {
    case "blank": case "not_exists": return "missing_field";
    case "longer_than": return "field_too_long";
    case "not_email": return "invalid_email";
    default: return "check_failed";
  }
}

/** One write, however many rules matched. */
export function countHits(env: Env, rules: Rule[]): D1PreparedStatement[] {
  if (!rules.length) return [];
  return [env.DB.prepare("UPDATE inbox_rules SET hit_count = hit_count + 1 WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(rules.map((r) => r.id)))];
}

/** Adds a rule after the others of its stage. */
function insertRule(env: Env, r: Omit<Rule, "hit_count">): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO inbox_rules (id, inbox_id, stage, name, enabled, priority, match_type, conditions_json, action_json, source_ids, created_at)
     VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(priority), 0) + 1 FROM inbox_rules WHERE inbox_id = ? AND stage = ?), ?, ?, ?, ?, ?)`,
  ).bind(r.id, r.inbox_id, r.stage, r.name, r.enabled ? 1 : 0, r.inbox_id, r.stage, r.match_type, JSON.stringify(r.conditions), JSON.stringify(r.action), JSON.stringify(r.source_ids), r.created_at);
}

// ---- the spam trap ------------------------------------------------------------------------------

export const trapRuleId = (inboxId: string) => `trap:${inboxId}`;

/** The conditions that catch a bot filling in a hidden field. Where other senders post too, only a website's posts are looked at. */
export const trapConditions = (field: string, mixed = false): Condition[] => [
  { field: `body.${field}`, op: "exists", value: "" },
  { field: `body.${field}`, op: "not_equals", value: "" },
  ...(mixed ? [{ field: "meta.auth", op: "equals", value: "origin" } as const] : []),
];

/**
 * An inbox's `honeypot_field` setting is kept as a rule of its own. Setting it points that rule at the field, leaving it
 * switched on or off and where it was in the order; clearing it removes the rule.
 */
export async function setSpamTrap(env: Env, inboxId: string, field: string, mixed = false): Promise<void> {
  if (!field) {
    await env.DB.prepare("DELETE FROM inbox_rules WHERE id = ?").bind(trapRuleId(inboxId)).run();
    return;
  }
  await env.DB.prepare(
    `INSERT INTO inbox_rules (id, inbox_id, stage, name, enabled, priority, match_type, conditions_json, action_json, created_at)
     VALUES (?, ?, 'categorize', 'Spam trap', 1, 0, 'all', ?, '{"type":"spam"}', ?)
     ON CONFLICT(id) DO UPDATE SET match_type = 'all', conditions_json = excluded.conditions_json`,
  ).bind(trapRuleId(inboxId), inboxId, JSON.stringify(trapConditions(field, mixed)), Date.now()).run();
}

/** The one body field these conditions look at, as the setting would hold it, or "" when there is no such one field. */
export function trapFieldOf(all: Condition[]): string {
  const conditions = all.filter((c) => c.field !== "meta.auth");
  const field = conditions[0]?.field ?? "";
  if (!field.startsWith("body.") || conditions.some((c) => c.field !== field)) return "";
  const name = field.slice(5);
  return name.length <= 64 && isValidFieldName(name) ? name : "";
}

// ---- what someone typed -------------------------------------------------------------------------

export function parseConditions(raw: unknown): Condition[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("Add at least one condition.", "conditions");
  if (raw.length > MAX_CONDITIONS) throw new ValidationError(`At most ${MAX_CONDITIONS} conditions.`, "conditions");
  return raw.map((item) => {
    const o = (item ?? {}) as Record<string, unknown>;
    const op = o.op as Condition["op"];
    const c: Condition = { field: String(o.field ?? "").trim(), op, value: typeof o.value === "string" || typeof o.value === "number" ? String(o.value).replace(/\r\n?/g, "\n").trim() : "" };
    const problem = conditionProblem(c);
    if (problem) throw new ValidationError(problem, "conditions");
    return valued(c.op) ? c : { ...c, value: "" };
  });
}

/** What a rule may name besides its relay targets: the inbox's sources and categories, by id. */
export interface Known { sources: Set<string>; categories: Set<string> }
const strings = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string"))] : []);

function parseAction(stage: RuleStage, raw: unknown, targets: Set<string>, known: Known): RuleAction {
  const a = (raw ?? {}) as { type?: unknown; category_ids?: unknown; target_ids?: unknown; all?: unknown; message?: unknown };
  const bad = (message: string) => new ValidationError(message, "action");
  if (stage === "drop") return { type: "drop" };
  if (stage === "check") {
    const message = typeof a.message === "string" ? a.message.trim() : "";
    if (message.length > MAX_MESSAGE) throw bad(`What the sender is told can be at most ${MAX_MESSAGE} characters.`);
    return { type: "reject", message: message || "This message didn't pass the inbox's checks." };
  }
  if (stage === "categorize") {
    if (a.type === "label") {
      const category_ids = strings(a.category_ids);
      if (!category_ids.length) throw bad("Choose at least one category.");
      if (category_ids.some((id) => !known.categories.has(id))) throw bad("One of those categories isn't there any more.");
      return { type: "label", category_ids };
    }
    if (a.type !== "spam" && a.type !== "archive") throw bad("Choose a category, spam or archive.");
    return { type: a.type };
  }
  if (a.type !== "route_to" && a.type !== "suppress") throw bad("Choose whether to send or not send.");
  const ids = strings(a.target_ids);
  if (ids.some((id) => !targets.has(id))) throw bad("One of those relays isn't there any more.");
  if (a.type === "suppress" && a.all === true) return { type: "suppress", target_ids: [], all: true };
  if (!ids.length) throw bad("Choose at least one relay.");
  return { type: a.type, target_ids: ids };
}

export interface RuleInput { stage: RuleStage; name: string; enabled: boolean; match_type: MatchType; conditions: Condition[]; action: RuleAction; source_ids: string[] }

/** `targets` are the inbox's relay target ids. A rule that discards messages has to be confirmed. */
export function parseRuleInput(body: unknown, targets: Set<string>, existing?: Rule, known: Known = { sources: new Set(), categories: new Set() }): RuleInput {
  if (!body || typeof body !== "object") throw new ValidationError("Invalid body");
  const b = body as Record<string, unknown>;
  const stage = existing?.stage ?? (RULE_STAGES.find((s) => s === b.stage) as RuleStage | undefined);
  if (!stage) throw new ValidationError("stage must be drop, check, categorize or relay.", "stage");
  const name = typeof b.name === "string" ? b.name.trim() : (existing?.name ?? "");
  if (!name || name.length > 80) throw new ValidationError("Give the rule a name (up to 80 characters).", "name");
  const match_type: MatchType = b.match_type === undefined ? (existing?.match_type ?? "all") : b.match_type === "any" ? "any" : b.match_type === "everything" ? "everything" : "all";
  const action = b.action === undefined && existing ? existing.action : parseAction(stage, b.action, targets, known);
  if (match_type === "everything" && stage !== "relay" && action.type !== "label") throw new ValidationError("Only a relay or a category rule can match every message.", "match_type");
  const enabled = typeof b.enabled === "boolean" ? b.enabled : (existing?.enabled ?? true);
  // Matching every message needs no conditions. A rule that did, and is changed to look at them, must be given some.
  const conditions = match_type === "everything" ? [] : b.conditions === undefined && existing?.conditions.length ? existing.conditions : parseConditions(b.conditions);
  if (stage !== "relay" && conditions.some((c) => c.field === CATEGORY_FIELD)) throw new ValidationError("Only a relay rule can look at categories: they aren't settled before then.", "conditions");
  const source_ids = b.source_ids === undefined ? (existing?.source_ids ?? []) : strings(b.source_ids);
  if (b.source_ids !== undefined && source_ids.some((id) => !known.sources.has(id))) throw new ValidationError("One of those sources isn't there any more.", "source_ids");
  // Renaming it or switching it off needs no second thought; changing what it catches does.
  const catchesMore = !existing || b.conditions !== undefined || b.match_type !== undefined || b.source_ids !== undefined;
  if (stage === "drop" && catchesMore && b.confirm !== true) {
    throw new ValidationError("Dropped messages are never saved and cannot be recovered. Confirm that to save this rule.", "confirm");
  }
  return { stage, name, enabled, match_type, conditions, action, source_ids };
}

export async function createRule(env: Env, inboxId: string, input: RuleInput): Promise<Rule> {
  const rule: Rule = { ...input, id: uuid(), inbox_id: inboxId, hit_count: 0, created_at: Date.now() };
  await insertRule(env, rule).run();
  return rule;
}

/** Takes a relay that is gone out of the rules that name it. One left naming nothing is switched off, not deleted. */
export async function forgetTarget(env: Env, inboxId: string, targetId: string): Promise<void> {
  const writes = ofStage(await listRules(env, inboxId), "relay").flatMap((r) => {
    if ((r.action.type !== "route_to" && r.action.type !== "suppress") || !r.action.target_ids.includes(targetId)) return [];
    const target_ids = r.action.target_ids.filter((id) => id !== targetId);
    return [env.DB.prepare("UPDATE inbox_rules SET action_json = ?, enabled = ? WHERE id = ?")
      .bind(JSON.stringify({ ...r.action, target_ids }), r.enabled && target_ids.length ? 1 : 0, r.id)];
  });
  if (writes.length) await env.DB.batch(writes);
}

/**
 * Takes a source or a category that is gone out of the rules that name it. A rule that was only about it is switched off: with
 * nothing left it would otherwise catch everything, or do nothing without saying so.
 */
export async function forgetNamed(env: Env, inboxId: string, what: "source" | "category", id: string): Promise<void> {
  const field = what === "source" ? SOURCE_FIELD : CATEGORY_FIELD;
  const writes = (await listRules(env, inboxId)).flatMap((r) => {
    let { action, source_ids } = r;
    let empty = false;
    const conditions = r.conditions.map((c) => {
      if (c.field !== field || !c.value.split("\n").includes(id)) return c;
      const value = c.value.split("\n").filter((x) => x !== id).join("\n");
      if (!value) { empty = true; return c; }
      return { ...c, value };
    });
    if (what === "category" && action.type === "label" && action.category_ids.includes(id)) {
      action = { type: "label", category_ids: action.category_ids.filter((x) => x !== id) };
      if (!action.category_ids.length) empty = true;
    }
    // One limited to this source alone keeps its (now dead) id, so switching it on again can't make it apply to every source.
    if (what === "source" && source_ids.includes(id)) {
      if (source_ids.length === 1) empty = true;
      else source_ids = source_ids.filter((x) => x !== id);
    }
    if (!empty && JSON.stringify([conditions, action, source_ids]) === JSON.stringify([r.conditions, r.action, r.source_ids])) return [];
    return [env.DB.prepare("UPDATE inbox_rules SET conditions_json = ?, action_json = ?, source_ids = ?, enabled = ? WHERE id = ?")
      .bind(JSON.stringify(conditions), JSON.stringify(action), JSON.stringify(source_ids), r.enabled && !empty ? 1 : 0, r.id)];
  });
  if (writes.length) await env.DB.batch(writes);
}

// ---- stored messages, as rules see them ---------------------------------------------------------

export interface StoredMessage { id: string; created_at: number; title: string; envelope: Envelope; source_id: string | null }
type StoredRow = SourceRow & { id: string; created_at: number; country: string | null; visitor_hash: string | null; source_id: string | null };

/** Messages of one inbox that say something about who sends what: not failed signature checks, which anyone can make up, nor held ones. */
const TELLING = `(body IS NOT NULL OR body_key IS NOT NULL) AND COALESCE(error_code, '') NOT IN ('invalid_signature', '${HELD}')`;

/**
 * The inbox's messages that `where` picks, newest first, as many of `limit` as may be opened at once (`more` when that wasn't all).
 * One whose body can't be had from R2 is left out.
 */
export async function storedMessages(env: Env, inbox: ViewInbox & Pick<InternalInbox, "id" | "one" | "kind">, limit: number, where = "1 = 1", args: unknown[] = []): Promise<{ messages: StoredMessage[]; last: number | null; more: boolean }> {
  const rows = (await env.DB.prepare(
    `SELECT id, created_at, country, visitor_hash, source_id, ${SOURCE_COLUMNS.join(", ")} FROM messages WHERE mapping_id = ? AND ${TELLING} AND ${where} ORDER BY created_at DESC LIMIT ?`,
  ).bind(inbox.id, ...args, limit).all<StoredRow>()).results;
  const page = rows.slice(0, pageThatFits(rows));
  const [sources, filed] = inbox.one ? await Promise.all([listSources(env, inbox.id), categoriesOf(env, page.map((r) => r.id))]) : [[], new Map<string, string[]>()];
  const messages: StoredMessage[] = [];
  for (const row of page) {
    let received;
    try {
      received = await receivedOf(env, row);
    } catch {
      continue;
    }
    if (!received) continue;
    const seen = asSource(inbox, sources.find((s) => s.id === row.source_id), row.auth_via);
    const envelope = await storedEnvelope(received, row.auth_via, row.country, seen.honeypot_field, { visitor: row.visitor_hash, source: row.source_id, categories: filed.get(row.id) ?? [] });
    const view = await viewOf(received, seen, row);
    const notice = noticeFrom({ inboxName: seen.name, kind: "generic", subject: view.subject, fields: view.fields, url: "", at: row.created_at });
    const from = view.fields.find(([k]) => k.toLowerCase() === "email")?.[1] ?? "";
    messages.push({ id: row.id, created_at: row.created_at, source_id: row.source_id, envelope, title: [from, notice.body || notice.title].filter(Boolean).join(" · ").replace(/\s+/g, " ").slice(0, 120) });
  }
  return { messages, last: page.at(-1)?.created_at ?? null, more: rows.length === limit || page.length < rows.length };
}

// ---- testing a draft ----------------------------------------------------------------------------

const RECENT = 20;
const MAX_PATHS = 120;

function pathsOf(env: Envelope, into: Map<string, string>) {
  const add = (path: string, value: string) => {
    if (into.size < MAX_PATHS && !into.has(path)) into.set(path, value.replace(/\s+/g, " ").slice(0, 60));
  };
  const walk = (node: Record<string, unknown>, prefix: string, depth: number) => {
    for (const [key, value] of Object.entries(node)) {
      if (key === "cf-turnstile-response") continue;
      if (value && typeof value === "object" && !Array.isArray(value) && depth < 4) walk(value as Record<string, unknown>, `${prefix}${key}.`, depth + 1);
      else add(`${prefix}${key}`, asText(value));
    }
  };
  add(ANY_FIELD, "any field");
  walk(env.body, "body.", 1);
  for (const [name, value] of Object.entries(env.header)) add(`header.${name}`, value);
  for (const key of ["content_type", "country", "size_bytes", "links", "auth", "visitor"] as const) if (env.meta[key] != null) add(`meta.${key}`, String(env.meta[key]));
  add("meta.ip", "not saved");
  add("raw", env.raw);
}

/** What a stored message can't answer: headers that carry secrets, and the sender's address. */
const unsavedField = (field: string) => field === "meta.ip" || (field.startsWith("header.") && !isKeptHeader(field.slice(7).trim().toLowerCase()));

function whyNot(conditions: Condition[], env: Envelope): string {
  const failed = conditions.find((c) => !unsavedField(c.field) && !holds(c, env));
  if (!failed || failed.field === ANY_FIELD) return "";
  const value = readField(env, failed.field);
  if (value === undefined) return `${failed.field} is missing`;
  return `${failed.field} is ${value.trim() ? value.replace(/\s+/g, " ").slice(0, 40) : "empty"}`;
}

/** Runs a draft over the latest stored messages. Dropped ones were never stored, so they can't be among them. */
export async function testRule(env: Env, inbox: InternalInbox, draft: { match_type: MatchType; conditions: Condition[]; source_ids?: string[] }): Promise<RuleTest> {
  const { messages } = await storedMessages(env, inbox, RECENT);
  const fields = new Map<string, string>();
  const unsaved = [...new Set(draft.conditions.map((c) => c.field).filter(unsavedField))];
  const results: TestResult[] = [];
  for (const { id, title, created_at, envelope, source_id } of messages) {
    pathsOf(envelope, fields);
    if (!appliesTo({ source_ids: draft.source_ids ?? [] }, source_id)) {
      results.push({ id, title, created_at, match: false, why: "From another source" });
      continue;
    }
    // Each condition is yes, no, or (for something never saved) unknown.
    const each = draft.conditions.map((c) => (unsavedField(c.field) ? null : holds(c, envelope)));
    const decided = draft.match_type === "any" ? true : false; // the answer that settles it on its own
    const match = draft.match_type === "everything" ? true : !each.length ? null : each.includes(decided) ? decided : each.includes(null) ? null : !decided;
    results.push({ id, title, created_at, match, why: match === false ? whyNot(draft.conditions, envelope) : "" });
  }
  const order = ["body.", "header.", "meta.", "raw"];
  const rank = (path: string) => order.findIndex((o) => path.startsWith(o));
  return { results, fields: [...fields].map(([path, sample]) => ({ path, sample })).sort((a, b) => rank(a.path) - rank(b.path)), unsaved };
}
