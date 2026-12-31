// The one inbox: what it is, who may post to it (sources), and what its posts are filed under (categories).

import { Hono, type Context } from "hono";
import type { Env } from "../../env";
import { uuid } from "../../crypto";
import { ValidationError, getInboxById, ownedBy, ownedMessages, publicInbox, rowToKey, type InternalInbox } from "../../inboxes";
import { ensureOne, getOne } from "../../one";
import { MAX_SOURCES, limitsOfType, listSources, publicSource, rowToSource, sourceSecretContext, sourceTurnstileContext, type InternalSource, type SourceRow } from "../../sources";
import { MAX_CATEGORIES, categoryIds, createCategory, listCategories, nameProblem } from "../../categories";
import { createRule, forgetNamed, listRules, ofStage } from "../../rules";
import { normalizeOrigin } from "../../origins";
import { seal } from "../../secret-box";
import { siteIcon } from "../../source-icon";
import { generateSigningSecret, validSecret } from "../../signing";
import { destinationRows } from "../../relays";
import { rowToDestination } from "../../destinations";
import { forwardingProblem } from "../../forwarding";
import { CATEGORY_COLORS, SOURCE_LABELS, SOURCE_TYPES, schemeOf, siteOf, type SourceType } from "../../../shared/sources";
import { MAX_RULES_PER_STAGE } from "../../../shared/rules";
import { emailTargetId } from "../../../shared/targets";
import { createKey, err, notIncluded } from "./shared";

export const sources = new Hono<{ Bindings: Env }>();
type Ctx = Context<{ Bindings: Env }>;

/** Everything the dashboard needs to draw the inbox, its settings and the sidebar. The first time, this makes the inbox. */
sources.get("/inbox", async (c) => {
  const readOnly = c.env.TENANT !== undefined && (await c.env.EXTENSION?.readOnly?.(c.env, c.env.TENANT));
  const inbox = readOnly ? await getOne(c.env) : await ensureOne(c.env);
  if (!inbox) return c.json({ ok: true, inbox: null, sources: [], categories: [], keys: [], destinations: [] });
  const [list, categories, destinations, keys] = await Promise.all([
    listSources(c.env, inbox.id), listCategories(c.env, inbox.id), destinationRows(c.env, inbox.id),
    c.env.DB.prepare("SELECT * FROM api_keys WHERE mapping_id = ? AND scope = 'read' ORDER BY created_at DESC").bind(inbox.id).all(),
  ]);
  return c.json({ ok: true, inbox: publicInbox(inbox), sources: list.map(publicSource), categories, destinations: destinations.map(rowToDestination), keys: keys.results.map(rowToKey) });
});

/** The icon of the site a source is (source-icon.ts). The address a browser asks for names the site too, so a changed one is asked for anew. */
sources.get("/sources/:sourceId/icon", async (c) => {
  const mine = ownedMessages(c.env, "s.inbox_id");
  const row = await c.env.DB.prepare(`SELECT s.* FROM sources s WHERE s.id = ? AND ${mine.sql}`).bind(c.req.param("sourceId"), ...mine.args).first<SourceRow>();
  const site = row && siteOf(rowToSource(row));
  return site ? siteIcon(site, (job) => c.executionCtx.waitUntil(job)) : err(c, 404, "not_found", "No icon");
});

/** The one inbox by the id in the path. Older inboxes have neither sources nor categories. */
async function theOne(c: Ctx): Promise<InternalInbox | Response> {
  const inbox = await getInboxById(c.env, c.req.param("id") ?? "");
  return inbox?.one ? inbox : err(c, 404, "not_found", "Inbox not found");
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const refuse = (c: Ctx, e: unknown) => {
  if (e instanceof ValidationError) return err(c, 400, "validation", e.message, e.field);
  throw e;
};

function parseOrigins(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > 25) throw new ValidationError("At most 25 websites.", "allowed_origins");
  const out = [...new Set(list.map((o) => {
    const n = typeof o === "string" ? normalizeOrigin(o) : null;
    if (!n) throw new ValidationError(`"${String(o)}" isn't a website address. Use https://example.com or https://*.example.com.`, "allowed_origins");
    return n;
  }))];
  if (!out.length) throw new ValidationError("Enter your website, for example https://example.com.", "allowed_origins");
  return out;
}

function parseName(raw: unknown): string {
  const name = text(raw);
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 60 || /[\u0000-\u001F\u007F]/.test(name)) throw new ValidationError("Give the source a name (up to 60 characters).", "name");
  return name;
}

function parseLimit(raw: unknown, field: string, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ValidationError(`Enter a whole number from ${min} to ${max}.`, field);
  return n;
}

/** The secret a signed source checks with: the one pasted, or a new one (`made`, shown once). */
function signingSecret(type: SourceType, raw: unknown): { secret: string; made: boolean } {
  const scheme = schemeOf(type);
  const pasted = text(raw);
  if (!pasted) {
    // Stripe makes its own secret: there is nothing to generate on this side.
    if (scheme === "stripe") throw new ValidationError("Paste the signing secret Stripe shows for the endpoint (whsec_…).", "secret");
    return { secret: generateSigningSecret(scheme), made: true };
  }
  if (!validSecret(scheme, pasted)) throw new ValidationError(scheme === "stripe" ? "That isn't a Stripe signing secret. It starts with whsec_." : scheme === "standard" ? "That isn't a valid signing secret. It should look like whsec_ followed by base64." : "That secret isn't usable.", "secret");
  return { secret: pasted, made: false };
}

/** With accounts, what stops the account having one more category; null when nothing does. */
async function categoryRefused(c: Ctx, inboxId: string): Promise<Response | null> {
  const have = (await categoryIds(c.env, inboxId)).size;
  if (c.env.TENANT !== undefined && c.env.EXTENSION) {
    const plan = await c.env.EXTENSION.limits(c.env, c.env.TENANT);
    if (have >= plan.inboxes) return err(c, 403, "plan_limit", `Your plan allows ${plan.inboxes} categories. Delete one you don't use to make another.`);
  }
  return have >= MAX_CATEGORIES ? err(c, 400, "too_many_categories", `At most ${MAX_CATEGORIES} categories.`) : null;
}

/**
 * An account's first website gets its posts emailed to the address the extension offers (`defaultEmail`), so the first one reaches
 * its owner's mail with nothing set up. It is a relay rule for that source alone, which shows in Rules: webhooks aren't emailed.
 */
async function emailFirstWebsite(env: Env, inbox: InternalInbox, source: { id: string; name: string }): Promise<void> {
  if (inbox.forward_to.length || env.TENANT === undefined || !env.EXTENSION?.defaultEmail) return;
  const to = (await env.EXTENSION.defaultEmail(env, env.TENANT).catch(() => null))?.toLowerCase();
  if (!to || (await forwardingProblem(env, { ...inbox, forward_enabled: true, forward_to: [to] }))) return;
  const mine = ownedBy(env);
  await env.DB.prepare(`UPDATE mappings SET forward_enabled = 1, forward_to = ?, forward_modes = ? WHERE id = ? AND ${mine.sql}`)
    .bind(JSON.stringify([to]), JSON.stringify({ [to]: { mode: "rule_only" } }), inbox.id, ...mine.args).run();
  await createRule(env, inbox.id, { stage: "relay", name: `Email me posts from ${source.name}`.slice(0, 80), enabled: true, match_type: "everything", conditions: [], source_ids: [source.id], action: { type: "route_to", target_ids: [emailTargetId(to)] } });
}

/**
 * Adds a source. With `category_id`, or `new_category` (a name), everything it sends is put in that category, by an ordinary rule.
 * A key or a secret made here is in the answer, once.
 */
sources.post("/inboxes/:id/sources", async (c) => {
  const inbox = await theOne(c);
  if (inbox instanceof Response) return inbox;
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const type = SOURCE_TYPES.find((t) => t === body?.type);
  if (!type) return err(c, 400, "validation", `type must be one of ${SOURCE_TYPES.join(", ")}.`, "type");
  try {
    const name = parseName(body?.name ?? SOURCE_LABELS[type]);
    const allowed = type === "website" ? parseOrigins(body?.allowed_origins) : [];
    const turnstile = type === "website" ? text(body?.turnstile_secret).slice(0, 200) : "";
    const signing = schemeOf(type) ? signingSecret(type, body?.secret) : null;
    if (signing) {
      const refused = await notIncluded(c, "signing");
      if (refused) return refused;
    }
    const have = await listSources(c.env, inbox.id);
    if (have.length >= MAX_SOURCES) return err(c, 400, "too_many_sources", `At most ${MAX_SOURCES} sources.`);
    let category = text(body?.category_id);
    const fresh = category ? "" : text(body?.new_category);
    if (category && !(await categoryIds(c.env, inbox.id)).has(category)) throw new ValidationError("That category isn't there any more.", "category_id");
    if (fresh) {
      const problem = await nameProblem(c.env, inbox.id, fresh);
      if (problem) throw new ValidationError(problem, "new_category");
      const refused = await categoryRefused(c, inbox.id);
      if (refused) return refused;
    }
    if ((category || fresh) && ofStage(await listRules(c.env, inbox.id), "categorize").length >= MAX_RULES_PER_STAGE) return err(c, 400, "too_many_rules", `At most ${MAX_RULES_PER_STAGE} rules in a stage.`);

    const id = uuid();
    const usual = limitsOfType(type);
    const limits = {
      rate_limit_max: body?.rate_limit_max === undefined ? usual.rate_limit_max : parseLimit(body.rate_limit_max, "rate_limit_max", 1, 100000),
      rate_limit_window: body?.rate_limit_window === undefined ? usual.rate_limit_window : parseLimit(body.rate_limit_window, "rate_limit_window", 10, 86400),
      daily_limit: body?.daily_limit === undefined ? usual.daily_limit : parseLimit(body.daily_limit, "daily_limit", 0, 1000000),
    };
    await c.env.DB.prepare(
      `INSERT INTO sources (id, inbox_id, type, name, enabled, allowed_origins, turnstile_secret, signing_secret, rate_limit_max, rate_limit_window, daily_limit, created_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id, inbox.id, type, name, JSON.stringify(allowed), turnstile ? await seal(c.env, turnstile, sourceTurnstileContext(id)) : "", signing ? await seal(c.env, signing.secret, sourceSecretContext(id)) : "",
      limits.rate_limit_max, limits.rate_limit_window, limits.daily_limit, Date.now(),
    ).run();
    const api_key = type === "key" || type === "url" ? await createKey(c.env, inbox.id, name, type === "key" ? "send" : "hook", id) : null;
    if (fresh) category = await createCategory(c.env, inbox.id, fresh);
    if (category) await createRule(c.env, inbox.id, { stage: "categorize", name: `From ${name}`.slice(0, 80), enabled: true, match_type: "everything", conditions: [], source_ids: [id], action: { type: "label", category_ids: [category] } });
    if (type === "website" && !have.some((s) => s.type === "website")) await emailFirstWebsite(c.env, inbox, { id, name });
    const made = (await listSources(c.env, inbox.id)).find((s) => s.id === id)!;
    return c.json({ ok: true, source: publicSource(made), category_id: category || null, api_key, secret: signing?.made ? signing.secret : null }, 201);
  } catch (e) {
    return refuse(c, e);
  }
});

async function theSource(c: Ctx): Promise<{ inbox: InternalInbox; source: InternalSource } | Response> {
  const inbox = await theOne(c);
  if (inbox instanceof Response) return inbox;
  const source = (await listSources(c.env, inbox.id)).find((s) => s.id === c.req.param("sourceId"));
  return source ? { inbox, source } : err(c, 404, "not_found", "Source not found");
}

sources.patch("/inboxes/:id/sources/:sourceId", async (c) => {
  const found = await theSource(c);
  if (found instanceof Response) return found;
  const { source: s } = found;
  const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  try {
    const name = body.name === undefined ? s.name : parseName(body.name);
    const enabled = typeof body.enabled === "boolean" ? body.enabled : s.enabled;
    const allowed = s.type === "website" && body.allowed_origins !== undefined ? parseOrigins(body.allowed_origins) : s.allowed_origins;
    const turnstile = s.type !== "website" || body.turnstile_secret === undefined ? s._turnstile : text(body.turnstile_secret) ? await seal(c.env, text(body.turnstile_secret).slice(0, 200), s._turnstileContext) : "";
    let secret = s._secret;
    if (schemeOf(s.type) && text(body.secret)) {
      const refused = await notIncluded(c, "signing");
      if (refused) return refused;
      secret = await seal(c.env, signingSecret(s.type, body.secret).secret, s._secretContext);
    }
    const limit = (field: "rate_limit_max" | "rate_limit_window" | "daily_limit", min: number, max: number) => (body[field] === undefined ? s[field] : parseLimit(body[field], field, min, max));
    const theirs = ownedMessages(c.env, "inbox_id");
    await c.env.DB.prepare(
      `UPDATE sources SET name = ?, enabled = ?, allowed_origins = ?, turnstile_secret = ?, signing_secret = ?, rate_limit_max = ?, rate_limit_window = ?, daily_limit = ? WHERE id = ? AND ${theirs.sql}`,
    ).bind(name, enabled ? 1 : 0, JSON.stringify(allowed), turnstile, secret, limit("rate_limit_max", 1, 100000), limit("rate_limit_window", 10, 86400), limit("daily_limit", 0, 1000000), s.id, ...theirs.args).run();
    return c.json({ ok: true });
  } catch (e) {
    return refuse(c, e);
  }
});

const revokeKeys = (env: Env, sourceId: string) => {
  const theirs = ownedMessages(env);
  return env.DB.prepare(`UPDATE api_keys SET revoked_at = ? WHERE source_id = ? AND revoked_at IS NULL AND ${theirs.sql}`).bind(Date.now(), sourceId, ...theirs.args);
};

/** A new key or signing secret in place of the old one, which stops working at once. Shown once. */
sources.post("/inboxes/:id/sources/:sourceId/rotate", async (c) => {
  const found = await theSource(c);
  if (found instanceof Response) return found;
  const { inbox, source: s } = found;
  if (s.type === "key" || s.type === "url") {
    await revokeKeys(c.env, s.id).run();
    return c.json({ ok: true, api_key: await createKey(c.env, inbox.id, s.name, s.type === "key" ? "send" : "hook", s.id), secret: null });
  }
  if (!schemeOf(s.type) || s.type === "stripe") return err(c, 400, "validation", s.type === "stripe" ? "Stripe makes this secret. Roll it there, then paste the new one here." : "This source has no secret.");
  const refused = await notIncluded(c, "signing");
  if (refused) return refused;
  const secret = generateSigningSecret(schemeOf(s.type));
  const theirs = ownedMessages(c.env, "inbox_id");
  await c.env.DB.prepare(`UPDATE sources SET signing_secret = ? WHERE id = ? AND ${theirs.sql}`).bind(await seal(c.env, secret, s._secretContext), s.id, ...theirs.args).run();
  return c.json({ ok: true, api_key: null, secret });
});

/** What it sent stays. Rules that were only for it are switched off. */
sources.delete("/inboxes/:id/sources/:sourceId", async (c) => {
  const found = await theSource(c);
  if (found instanceof Response) return found;
  const theirs = ownedMessages(c.env, "inbox_id");
  const [, gone] = await c.env.DB.batch([revokeKeys(c.env, found.source.id), c.env.DB.prepare(`DELETE FROM sources WHERE id = ? AND ${theirs.sql}`).bind(found.source.id, ...theirs.args)]);
  if (gone.meta.changes) await forgetNamed(c.env, found.inbox.id, "source", found.source.id);
  return c.json({ ok: true });
});

// ---- categories ---------------------------------------------------------------------------------

sources.post("/inboxes/:id/categories", async (c) => {
  const inbox = await theOne(c);
  if (inbox instanceof Response) return inbox;
  const body = (await c.req.json().catch(() => null)) as { name?: unknown; color?: unknown } | null;
  const problem = await nameProblem(c.env, inbox.id, text(body?.name));
  if (problem) return err(c, 400, "validation", problem, "name");
  const refused = await categoryRefused(c, inbox.id);
  if (refused) return refused;
  const id = await createCategory(c.env, inbox.id, text(body?.name), body?.color);
  return c.json({ ok: true, category: (await listCategories(c.env, inbox.id)).find((x) => x.id === id) }, 201);
});

sources.patch("/inboxes/:id/categories/:categoryId", async (c) => {
  const inbox = await theOne(c);
  if (inbox instanceof Response) return inbox;
  const have = (await listCategories(c.env, inbox.id)).find((x) => x.id === c.req.param("categoryId"));
  if (!have) return err(c, 404, "not_found", "Category not found");
  const body = (await c.req.json().catch(() => null)) as { name?: unknown; color?: unknown } | null;
  const name = body?.name === undefined ? have.name : text(body.name);
  const problem = await nameProblem(c.env, inbox.id, name, have.id);
  if (problem) return err(c, 400, "validation", problem, "name");
  const theirs = ownedMessages(c.env, "inbox_id");
  await c.env.DB.prepare(`UPDATE categories SET name = ?, color = ? WHERE id = ? AND ${theirs.sql}`).bind(name, CATEGORY_COLORS.find((x) => x === body?.color) ?? have.color, have.id, ...theirs.args).run();
  return c.json({ ok: true });
});

/** Its messages stay, without the label. A rule that only filed things here is switched off. */
sources.delete("/inboxes/:id/categories/:categoryId", async (c) => {
  const inbox = await theOne(c);
  if (inbox instanceof Response) return inbox;
  const id = c.req.param("categoryId");
  const theirs = ownedMessages(c.env, "inbox_id");
  if (!(await categoryIds(c.env, inbox.id)).has(id)) return err(c, 404, "not_found", "Category not found");
  // The labels go first and by themselves, so it doesn't depend on the database being set to cascade.
  const [, gone] = await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM message_categories WHERE category_id = ? AND category_id IN (SELECT id FROM categories WHERE ${theirs.sql})`).bind(id, ...theirs.args),
    c.env.DB.prepare(`DELETE FROM categories WHERE id = ? AND ${theirs.sql}`).bind(id, ...theirs.args),
  ]);
  if (gone.meta.changes) await forgetNamed(c.env, inbox.id, "category", id);
  return c.json({ ok: true });
});
