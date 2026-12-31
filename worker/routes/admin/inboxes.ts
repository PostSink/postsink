// Inboxes, and the chat, push and webhook relays (destinations) on them.

import { parseRules } from "../../match";
import { claimAddress, claimNewAddress, releaseAddress } from "../../shards";
import { newShortAddress } from "../../address";
import { DESTINATION_TYPES, MAX_DESTINATIONS_PER_INBOX, deliverRow, noticeFrom, parseDestinationConfig, rowToDestination, sealConfig, type DestinationRow } from "../../destinations";
import { Hono } from "hono";
import type { Env } from "../../env";
import type { DestinationType } from "../../../shared/types";
import { uuid } from "../../crypto";
import { ValidationError, forgetMissing, getInboxById, listInboxesWithStats, ownedBy, ownedMessages, parseInboxInput, publicInbox, rowToKey, type InboxInput } from "../../inboxes";
import { forwardingProblem } from "../../forwarding";
import { saveFilterRules } from "../../filters";
import { forgetTarget, setSpamTrap } from "../../rules";
import { emailTargetId } from "../../../shared/targets";
import { destinationRows } from "../../relays";
import { sealTurnstile } from "../../secret-box";
import { err, notIncluded, checkForwarding, createKey, tooManyTests } from "./shared";
import { startTourOnce } from "../../tour";

export const inboxes = new Hono<{ Bindings: Env }>();

/**
 * A new website form made with no email copies gets them, to the address the extension offers (`defaultEmail`), so its first
 * message reaches its owner's mail with nothing set up. Only when that address passes the same check a chosen one would: if it
 * doesn't (the plan has no email, the address is failing), the inbox is made without, as asked.
 */
async function withDefaultEmail(env: Env, input: InboxInput): Promise<InboxInput> {
  if (input.kind !== "form" || input.forward_enabled || input.forward_to.length || env.TENANT === undefined || !env.EXTENSION?.defaultEmail) return input;
  const to = await env.EXTENSION.defaultEmail(env, env.TENANT).catch(() => null);
  if (!to) return input;
  const offered: InboxInput = { ...input, forward_enabled: true, forward_to: [to.toLowerCase()] };
  return (await forwardingProblem(env, offered)) ? input : offered;
}

/**
 * A short address (address.ts) no inbox has: not on this database, and, with shards, taken in the map before the inbox is
 * written, as the long address is. With 60 random bits a second try is all but never needed; the loop is there so it is never wrong.
 */
async function freshShort(env: Env): Promise<string> {
  for (let tries = 0; ; tries++) {
    const short = newShortAddress();
    const here = await env.DB.prepare("SELECT 1 FROM mappings WHERE short = ?1 OR slug = ?1").bind(short).first();
    if (!here && (await claimNewAddress(env, short))) return short;
    if (tries >= 5) throw new Error("Couldn't find a free short address.");
  }
}

inboxes.get("/inboxes", async (c) => {
  return c.json({ ok: true, inboxes: await listInboxesWithStats(c.env, { totals: c.req.query("totals") === "1" }) });
});

inboxes.post("/inboxes", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  let input;
  try {
    input = parseInboxInput(body, undefined, !!c.env.EXTENSION?.email);
  } catch (e) {
    if (e instanceof ValidationError) return err(c, 400, "validation", e.message, e.field);
    throw e;
  }
  const mine = ownedBy(c.env);
  const have = (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM mappings WHERE ${mine.sql}`).bind(...mine.args).first<{ n: number }>())?.n ?? 0;
  if (c.env.TENANT !== undefined && c.env.EXTENSION) {
    const plan = await c.env.EXTENSION.limits(c.env, c.env.TENANT);
    if (have >= plan.inboxes) return err(c, 403, "plan_limit", `Your plan allows ${plan.inboxes} categories. Delete one you don't use to make another.`);
  }
  input = await withDefaultEmail(c.env, input);
  const blocked = await checkForwarding(c, input);
  if (blocked) return blocked;
  const id = uuid();
  const now = Date.now();
  // With shards, the address is put in the map first, so a post to it finds this account's shard (shards.ts).
  await claimAddress(c.env, input.slug);
  const short = await freshShort(c.env);
  // receiver_email / sender_domain / verified_at are legacy NOT NULL columns of the `mappings` table; see schema.ts.
  await c.env.DB.prepare(
    `INSERT INTO mappings (id, slug, short, name, description, status, mode, kind, sender_email, sender_name, sender_domain, receiver_email, subject_template,
       reply_to_field, forward_rules, forward_match, forward_enabled, forward_provider, forward_to, allowed_origins, honeypot_field, turnstile_secret, filters, rate_limit_max, rate_limit_window,
       daily_limit, retention_days, verified_at, created_at, updated_at, user_id, drop_response)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  )
    .bind(
      id, input.slug, short, input.name, input.description, input.status, input.mode, input.kind, input.sender_email, input.sender_name,
      input.sender_email.split("@")[1] ?? "", input.subject_template, input.reply_to_field, JSON.stringify(input.forward_rules), input.forward_match, input.forward_enabled ? 1 : 0,
      input.forward_provider, JSON.stringify(input.forward_to), JSON.stringify(input.allowed_origins), input.honeypot_field, await sealTurnstile(c.env, id, input.turnstile_secret ?? ""),
      JSON.stringify(input.filters), input.rate_limit_max, input.rate_limit_window, input.daily_limit, input.retention_days, now, now,
      c.env.TENANT ?? "", input.drop_response,
    )
    .run();
  forgetMissing(c.env, input.slug);
  forgetMissing(c.env, short);
  if (input.honeypot_field) await setSpamTrap(c.env, id, input.honeypot_field);
  await saveFilterRules(c.env.DB, [{ id, mode: input.mode, replyToField: input.reply_to_field, filters: input.filters }]);
  let api_key: string | null = null;
  if (input.mode === "server") api_key = await createKey(c.env, id, "Default key");
  // The first inbox is where the dashboard's guided tour starts.
  if (have === 0) await startTourOnce(c.env);
  const inbox = (await getInboxById(c.env, id))!;
  return c.json({ ok: true, inbox: publicInbox(inbox), api_key }, 201);
});

inboxes.get("/inboxes/:id", async (c) => {
  const m = await getInboxById(c.env, c.req.param("id"));
  if (!m) return err(c, 404, "not_found", "Category not found");
  const keys = (await c.env.DB.prepare("SELECT * FROM api_keys WHERE mapping_id = ? ORDER BY created_at DESC").bind(m.id).all()).results.map(rowToKey);
  const destinations = (await destinationRows(c.env, m.id)).map(rowToDestination);
  return c.json({ ok: true, inbox: publicInbox(m), keys, destinations });
});

inboxes.patch("/inboxes/:id", async (c) => {
  const existing = await getInboxById(c.env, c.req.param("id"));
  if (!existing) return err(c, 404, "not_found", "Category not found");
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  let input;
  try {
    input = parseInboxInput(body, existing, !!c.env.EXTENSION?.email);
  } catch (e) {
    if (e instanceof ValidationError) return err(c, 400, "validation", e.message, e.field);
    throw e;
  }
  const blocked = await checkForwarding(c, input, existing);
  if (blocked) return blocked;
  await c.env.DB.prepare(
    `UPDATE mappings SET name=?, description=?, status=?, mode=?, kind=?, sender_email=?, sender_name=?, sender_domain=?, subject_template=?,
       reply_to_field=?, forward_rules=?, forward_match=?, forward_enabled=?, forward_provider=?, forward_to=?, allowed_origins=?, honeypot_field=?, turnstile_secret=?, rate_limit_max=?,
       rate_limit_window=?, daily_limit=?, retention_days=?, drop_response=?, updated_at=? WHERE id=? AND ${ownedBy(c.env).sql}`,
  )
    .bind(
      input.name, input.description, input.status, input.mode, input.kind, input.sender_email, input.sender_name, input.sender_email.split("@")[1] ?? "",
      input.subject_template, input.reply_to_field, JSON.stringify(input.forward_rules), input.forward_match, input.forward_enabled ? 1 : 0, input.forward_provider, JSON.stringify(input.forward_to),
      JSON.stringify(input.allowed_origins), input.honeypot_field,
      input.turnstile_secret === undefined ? existing._turnstile_secret : await sealTurnstile(c.env, existing.id, input.turnstile_secret),
      input.rate_limit_max, input.rate_limit_window, input.daily_limit, input.retention_days, input.drop_response,
      Date.now(), existing.id, ...ownedBy(c.env).args,
    )
    .run();
  if (input.honeypot_field !== existing.honeypot_field) await setSpamTrap(c.env, existing.id, input.honeypot_field);
  // An address taken off the list is no longer a relay any rule can name.
  for (const gone of existing.forward_to.filter((a) => !input.forward_to.includes(a))) await forgetTarget(c.env, existing.id, emailTargetId(gone));
  return c.json({ ok: true, inbox: publicInbox((await getInboxById(c.env, existing.id))!) });
});

inboxes.delete("/inboxes/:id", async (c) => {
  // Looked up with the owner clause here too, not only in ../admin.ts: nothing below is deleted unless the inbox is the account's.
  const inbox = await getInboxById(c.env, c.req.param("id"));
  if (!inbox) return c.json({ ok: true });
  const id = inbox.id;
  const mine = ownedBy(c.env);
  const theirs = (column: string) => ownedMessages(c.env, column);
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM messages WHERE mapping_id = ? AND ${theirs("mapping_id").sql}`).bind(id, ...theirs("mapping_id").args),
    c.env.DB.prepare(`DELETE FROM api_keys WHERE mapping_id = ? AND ${theirs("mapping_id").sql}`).bind(id, ...theirs("mapping_id").args),
    c.env.DB.prepare(`DELETE FROM destinations WHERE mapping_id = ? AND ${theirs("mapping_id").sql}`).bind(id, ...theirs("mapping_id").args),
    c.env.DB.prepare(`DELETE FROM inbox_rules WHERE inbox_id = ? AND ${theirs("inbox_id").sql}`).bind(id, ...theirs("inbox_id").args),
    c.env.DB.prepare(`DELETE FROM mappings WHERE id = ? AND ${mine.sql}`).bind(id, ...mine.args),
  ]);
  await releaseAddress(c.env, inbox.slug);
  if (inbox.short) await releaseAddress(c.env, inbox.short);
  return c.json({ ok: true });
});

// ---- destinations (chat and push) -------------------------------------------------------------

inboxes.post("/inboxes/:id/destinations", async (c) => {
  const m = await getInboxById(c.env, c.req.param("id"));
  if (!m) return err(c, 404, "not_found", "Category not found");
  const body = (await c.req.json().catch(() => null)) as { type?: unknown; name?: unknown; config?: unknown; rules?: unknown; mode?: unknown } | null;
  if (typeof body?.type !== "string" || !(DESTINATION_TYPES as string[]).includes(body.type)) return err(c, 400, "validation", "Choose Discord, Slack, Telegram, ntfy or Webhook.", "type");
  const parsed = parseDestinationConfig(body.type, body.config);
  if (!parsed.ok) return err(c, 400, "validation", parsed.message, parsed.field);
  const refused = await notIncluded(c, `relay:${body.type as DestinationType}`);
  if (refused) return refused;
  if (body.type === "webhook" && new URL((parsed.config as { url: string }).url).host === new URL(c.req.url).host) {
    return err(c, 400, "validation", "A webhook can't point back at this PostSink: it would send messages to itself.", "url");
  }
  const rules = parseRules(body.rules);
  if (!rules.ok) return err(c, 400, "validation", rules.message, "rules");
  if ((await destinationRows(c.env, m.id)).length >= MAX_DESTINATIONS_PER_INBOX) return err(c, 400, "too_many_destinations", `At most ${MAX_DESTINATIONS_PER_INBOX} destinations per inbox.`);
  const id = uuid();
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 60) : parsed.defaultName;
  await c.env.DB.prepare("INSERT INTO destinations (id, mapping_id, type, name, summary, config, enabled, rules, routing_mode, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)")
    .bind(id, m.id, body.type, name, parsed.summary, await sealConfig(c.env, id, parsed.config), JSON.stringify(rules.rules), body.mode === "rule_only" ? "rule_only" : "all", Date.now())
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM destinations WHERE id = ?").bind(id).first<DestinationRow>();
  return c.json({ ok: true, destination: rowToDestination(row!) }, 201);
});

/** Name, on/off and rules can change. The credentials can't: to use different ones, remove the destination and add it again. */
inboxes.patch("/inboxes/:id/destinations/:did", async (c) => {
  const theirs = ownedMessages(c.env);
  const row = await c.env.DB.prepare(`SELECT * FROM destinations WHERE id = ? AND mapping_id = ? AND ${theirs.sql}`).bind(c.req.param("did"), c.req.param("id"), ...theirs.args).first<DestinationRow>();
  if (!row) return err(c, 404, "not_found", "Destination not found");
  const body = (await c.req.json().catch(() => null)) as { name?: unknown; enabled?: unknown; rules?: unknown; mode?: unknown } | null;
  const mode = body?.mode === "all" || body?.mode === "rule_only" ? body.mode : row.routing_mode;
  const rules = body?.rules === undefined ? null : parseRules(body.rules);
  if (rules && !rules.ok) return err(c, 400, "validation", rules.message, "rules");
  const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim().slice(0, 60) : row.name;
  const enabled = typeof body?.enabled === "boolean" ? (body.enabled ? 1 : 0) : row.enabled;
  await c.env.DB.prepare(`UPDATE destinations SET name = ?, enabled = ?, rules = ?, routing_mode = ? WHERE id = ? AND ${theirs.sql}`)
    .bind(name, enabled, rules?.ok ? JSON.stringify(rules.rules) : row.rules, mode, row.id, ...theirs.args)
    .run();
  return c.json({ ok: true, destination: rowToDestination((await c.env.DB.prepare("SELECT * FROM destinations WHERE id = ?").bind(row.id).first<DestinationRow>())!) });
});

inboxes.delete("/inboxes/:id/destinations/:did", async (c) => {
  const theirs = ownedMessages(c.env);
  const gone = await c.env.DB.prepare(`DELETE FROM destinations WHERE id = ? AND mapping_id = ? AND ${theirs.sql}`).bind(c.req.param("did"), c.req.param("id"), ...theirs.args).run();
  if (gone.meta.changes) await forgetTarget(c.env, c.req.param("id"), c.req.param("did"));
  return c.json({ ok: true });
});

/** Sends a sample notification to this one destination now (even if it is switched off or its rules wouldn't match). */
inboxes.post("/inboxes/:id/destinations/:did/test", async (c) => {
  const m = await getInboxById(c.env, c.req.param("id"));
  const row = m && (await c.env.DB.prepare("SELECT * FROM destinations WHERE id = ? AND mapping_id = ?").bind(c.req.param("did"), m.id).first<DestinationRow>());
  if (!m || !row) return err(c, 404, "not_found", "Destination not found");
  const wait = await tooManyTests(c);
  if (wait) return wait;
  const fields: [string, string][] = [["title", "Test notification"], ["message", "If you can read this, this destination works."], ["status", "ok"], ["source", "PostSink"]];
  const { outcome } = await deliverRow(c.env, row, noticeFrom({ inboxName: m.name, kind: m.kind, subject: "Test notification", fields, url: `${new URL(c.req.url).origin}/mail/inbox/${m.id}`, at: Date.now() }));
  if (!outcome.ok) return err(c, 502, "delivery_failed", outcome.error);
  return c.json({ ok: true });
});
