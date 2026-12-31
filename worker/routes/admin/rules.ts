// An inbox's rules.

import { Hono } from "hono";
import type { Env } from "../../env";
import { ValidationError, getInboxById, ownedBy, ownedMessages, type InternalInbox } from "../../inboxes";
import { createRule, listRules, ofStage, parseRuleInput, storedMessages, testRule, trapFieldOf, trapRuleId, type Known } from "../../rules";
import { MAX_CONDITIONS, MAX_RULES_PER_STAGE, RULE_STAGES, conditionProblem, type Condition } from "../../../shared/rules";
import { destinationRows } from "../../relays";
import { emailTargets } from "../../../shared/targets";
import { categoryIds, recategorize } from "../../categories";
import { listSources } from "../../sources";
import { appliesTo, matches } from "../../../shared/rules";
import { err } from "./shared";

export const rulesRoutes = new Hono<{ Bindings: Env }>();

/** The ids a relay rule may name on this inbox. */
async function targetIds(env: Env, inbox: InternalInbox): Promise<Set<string>> {
  return new Set([...emailTargets(inbox).map((t) => t.id), ...(await destinationRows(env, inbox.id)).map((r) => r.id)]);
}

/** The sources and categories a rule may name. An older inbox has none. */
async function known(env: Env, inbox: InternalInbox): Promise<Known> {
  if (!inbox.one) return { sources: new Set(), categories: new Set() };
  const [sources, categories] = await Promise.all([listSources(env, inbox.id), categoryIds(env, inbox.id)]);
  return { sources: new Set(sources.map((s) => s.id)), categories };
}

function ruleError(c: Parameters<typeof err>[0], e: unknown) {
  if (e instanceof ValidationError) return err(c, 400, "validation", e.message, e.field);
  throw e;
}

rulesRoutes.get("/inboxes/:id/rules", async (c) => {
  const inbox = await getInboxById(c.env, c.req.param("id"));
  if (!inbox) return err(c, 404, "not_found", "Category not found");
  return c.json({ ok: true, rules: await listRules(c.env, inbox.id) });
});

rulesRoutes.post("/inboxes/:id/rules", async (c) => {
  const inbox = await getInboxById(c.env, c.req.param("id"));
  if (!inbox) return err(c, 404, "not_found", "Category not found");
  const body = await c.req.json().catch(() => null);
  try {
    const input = parseRuleInput(body, await targetIds(c.env, inbox), undefined, await known(c.env, inbox));
    if (ofStage(await listRules(c.env, inbox.id), input.stage).length >= MAX_RULES_PER_STAGE) {
      return err(c, 400, "too_many_rules", `At most ${MAX_RULES_PER_STAGE} rules in a stage.`);
    }
    return c.json({ ok: true, rule: await createRule(c.env, inbox.id, input) }, 201);
  } catch (e) {
    return ruleError(c, e);
  }
});

/** Runs a draft over the latest stored messages, without saving anything. Also lists the fields they have. */
rulesRoutes.post("/inboxes/:id/rules/test", async (c) => {
  const inbox = await getInboxById(c.env, c.req.param("id"));
  if (!inbox) return err(c, 404, "not_found", "Category not found");
  const body = (await c.req.json().catch(() => null)) as { match_type?: unknown; conditions?: unknown; source_ids?: unknown } | null;
  const given = Array.isArray(body?.conditions) ? (body.conditions as Condition[]).slice(0, MAX_CONDITIONS) : [];
  const complete = given.every((x) => typeof x?.field === "string" && typeof x.value === "string" && !conditionProblem(x));
  return c.json({ ok: true, ...(await testRule(c.env, inbox, { match_type: body?.match_type === "any" || body?.match_type === "everything" ? body.match_type : "all", conditions: complete ? given : [], source_ids: Array.isArray(body?.source_ids) ? body.source_ids.filter((x): x is string => typeof x === "string") : [] })) });
});

/** The order drop and spam / archive rules are checked in: `ids` lists a stage's rules, first one first. */
rulesRoutes.put("/inboxes/:id/rules/order", async (c) => {
  const inbox = await getInboxById(c.env, c.req.param("id"));
  if (!inbox) return err(c, 404, "not_found", "Category not found");
  const body = (await c.req.json().catch(() => null)) as { stage?: unknown; ids?: unknown } | null;
  const stage = RULE_STAGES.find((s) => s === body?.stage);
  const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
  const mine = stage ? ofStage(await listRules(c.env, inbox.id), stage).map((r) => r.id) : [];
  if (!stage || ids.length !== mine.length || !mine.every((id) => ids.includes(id))) {
    return err(c, 400, "validation", "The rules have changed. Reload and try again.", "ids");
  }
  const theirs = ownedMessages(c.env, "inbox_id");
  if (ids.length) await c.env.DB.batch(ids.map((id, i) => c.env.DB.prepare(`UPDATE inbox_rules SET priority = ? WHERE id = ? AND inbox_id = ? AND ${theirs.sql}`).bind(i + 1, id, inbox.id, ...theirs.args)));
  return c.json({ ok: true });
});

rulesRoutes.patch("/inboxes/:id/rules/:ruleId", async (c) => {
  const inbox = await getInboxById(c.env, c.req.param("id"));
  const rule = inbox && (await listRules(c.env, inbox.id)).find((r) => r.id === c.req.param("ruleId"));
  if (!inbox || !rule) return err(c, 404, "not_found", "Rule not found");
  const body = await c.req.json().catch(() => null);
  try {
    const next = parseRuleInput(body, await targetIds(c.env, inbox), rule, await known(c.env, inbox));
    const theirs = ownedMessages(c.env, "inbox_id");
    await c.env.DB.prepare(`UPDATE inbox_rules SET name = ?, enabled = ?, match_type = ?, conditions_json = ?, action_json = ?, source_ids = ? WHERE id = ? AND inbox_id = ? AND ${theirs.sql}`)
      .bind(next.name, next.enabled ? 1 : 0, next.match_type, JSON.stringify(next.conditions), JSON.stringify(next.action), JSON.stringify(next.source_ids), rule.id, inbox.id, ...theirs.args)
      .run();
    // The setting follows the spam trap rule, so the form's sample code and the message view name the same field.
    if (rule.id === trapRuleId(inbox.id) && trapFieldOf(next.conditions) !== inbox.honeypot_field) {
      const mine = ownedBy(c.env);
      await c.env.DB.prepare(`UPDATE mappings SET honeypot_field = ?, updated_at = ? WHERE id = ? AND ${mine.sql}`).bind(trapFieldOf(next.conditions), Date.now(), inbox.id, ...mine.args).run();
    }
    return c.json({ ok: true });
  } catch (e) {
    return ruleError(c, e);
  }
});

/**
 * Puts the messages already in the inbox that match a category rule into its categories, a page at a time: `before` is where the
 * last answer (`next`) left off. Nothing else about them changes, and nothing is relayed.
 */
rulesRoutes.post("/inboxes/:id/rules/:ruleId/apply", async (c) => {
  const inbox = await getInboxById(c.env, c.req.param("id"));
  const rule = inbox && (await listRules(c.env, inbox.id)).find((r) => r.id === c.req.param("ruleId"));
  if (!inbox || !rule) return err(c, 404, "not_found", "Rule not found");
  if (rule.action.type !== "label") return err(c, 400, "validation", "Only a rule that puts posts in a category can be used on posts that are already here.");
  const body = (await c.req.json().catch(() => null)) as { before?: unknown } | null;
  const before = typeof body?.before === "number" ? body.before : Number.MAX_SAFE_INTEGER;
  const { messages, last, more } = await storedMessages(c.env, inbox, 50, "status = 'received' AND trashed_at IS NULL AND created_at < ?", [before]);
  const matched = messages.filter((m) => appliesTo(rule, m.source_id) && matches(rule, m.envelope)).map((m) => m.id);
  if (matched.length) await recategorize(c.env, matched, rule.action.category_ids, []);
  return c.json({ ok: true, matched: matched.length, next: more ? last : null });
});

rulesRoutes.delete("/inboxes/:id/rules/:ruleId", async (c) => {
  const id = c.req.param("id");
  const ruleId = c.req.param("ruleId");
  const theirs = ownedMessages(c.env, "inbox_id");
  const gone = await c.env.DB.prepare(`DELETE FROM inbox_rules WHERE id = ? AND inbox_id = ? AND ${theirs.sql}`).bind(ruleId, id, ...theirs.args).run();
  // The spam trap rule and the setting that made it go together, so a form's sample code stops asking for the field.
  if (gone.meta.changes && ruleId === trapRuleId(id)) {
    const mine = ownedBy(c.env);
    await c.env.DB.prepare(`UPDATE mappings SET honeypot_field = '', updated_at = ? WHERE id = ? AND ${mine.sql}`).bind(Date.now(), id, ...mine.args).run();
  }
  return c.json({ ok: true });
});
