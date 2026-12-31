// Email addresses as relay targets of an inbox.

import { Hono, type Context } from "hono";
import type { Env } from "../../env";
import { ValidationError, getInboxById, ownedBy, parseInboxInput, publicInbox, type InboxInput, type InternalInbox } from "../../inboxes";
import { isEmail } from "../../filters";
import { forgetTarget } from "../../rules";
import { emailTargetId } from "../../../shared/targets";
import { composeSubmission, describeError, sendMail } from "../../mail";
import { managedEmail } from "../../relays";
import { err, checkForwarding, tooManyTests } from "./shared";

export const addresses = new Hono<{ Bindings: Env }>();

// Each address on the email relay is routed and switched on or off on its own. (The address goes in the body, not the
// path.) The sender they share is set with PATCH /inboxes/:id.

type AddressBody = { address?: unknown; mode?: unknown; enabled?: unknown; sender_email?: unknown; sender_name?: unknown; forward_provider?: unknown } | null;

/**
 * Saves the list of addresses and how each is set up. While forwarding was off every address counted as off, so turning
 * it on again keeps the others that way.
 */
async function saveAddresses(env: Env, inbox: InternalInbox, input: InboxInput, modes: InternalInbox["forward_modes"]) {
  const mine = ownedBy(env);
  await env.DB.prepare(`UPDATE mappings SET forward_to = ?, forward_enabled = ?, forward_modes = ?, forward_provider = ?, sender_email = ?, sender_name = ?, sender_domain = ?, updated_at = ? WHERE id = ? AND ${mine.sql}`)
    .bind(JSON.stringify(input.forward_to), input.forward_enabled ? 1 : 0, JSON.stringify(modes), input.forward_provider, input.sender_email, input.sender_name, input.sender_email.split("@")[1] ?? "", Date.now(), inbox.id, ...mine.args)
    .run();
}

const switchedOff = (inbox: InternalInbox): InternalInbox["forward_modes"] =>
  inbox.forward_enabled ? { ...inbox.forward_modes } : Object.fromEntries(inbox.forward_to.map((a) => [a, { ...inbox.forward_modes[a], off: true }]));

const withMode = (set: { mode?: "rule_only"; off?: boolean } | undefined, mode: unknown, enabled: unknown) => ({
  ...(mode === "rule_only" || (mode === undefined && set?.mode) ? { mode: "rule_only" as const } : {}),
  ...(enabled === false || (enabled === undefined && set?.off) ? { off: true } : {}),
});

async function putAddress(c: Context<{ Bindings: Env }>, adding: boolean) {
  const inbox = await getInboxById(c.env, c.req.param("id") ?? "");
  if (!inbox) return err(c, 404, "not_found", "Category not found");
  const body = (await c.req.json().catch(() => null)) as AddressBody;
  const address = typeof body?.address === "string" ? body.address.trim().toLowerCase() : "";
  const known = inbox.forward_to.includes(address);
  if (!adding && !known) return err(c, 404, "not_found", "That address isn't on this category.", "address");
  if (adding && !isEmail(address)) return err(c, 400, "validation", "Enter a valid email address.", "address");
  if (adding && known) return err(c, 400, "validation", "That address is already a relay here.", "address");

  const modes = switchedOff(inbox);
  modes[address] = withMode(modes[address], body?.mode === "all" || body?.mode === "rule_only" ? body.mode : undefined, adding ? true : body?.enabled);
  if (body?.mode === "all") delete modes[address].mode;
  const to = adding ? [...inbox.forward_to, address] : inbox.forward_to;
  const turningOn = adding || body?.enabled === true;
  let input: InboxInput;
  try {
    input = parseInboxInput({
      forward_to: to, forward_enabled: turningOn || inbox.forward_enabled,
      sender_email: body?.sender_email ?? inbox.sender_email, sender_name: body?.sender_name ?? inbox.sender_name, forward_provider: body?.forward_provider ?? inbox.forward_provider,
    }, inbox, !!c.env.EXTENSION?.email);
  } catch (e) {
    if (e instanceof ValidationError) return err(c, 400, "validation", e.message, e.field);
    throw e;
  }
  // Only this address has to be one that can be sent to; the others are as they were.
  if (turningOn) {
    const blocked = await checkForwarding(c, { ...input, forward_to: [address] }, { ...inbox, forward_to: inbox.forward_to.filter((a) => a !== address) });
    if (blocked) return blocked;
  }
  for (const [a, set] of Object.entries(modes)) if (!to.includes(a) || !Object.keys(set).length) delete modes[a];
  await saveAddresses(c.env, inbox, input, modes);
  return c.json({ ok: true, inbox: publicInbox((await getInboxById(c.env, inbox.id))!) }, adding ? 201 : 200);
}

addresses.post("/inboxes/:id/addresses", (c) => putAddress(c, true));
addresses.patch("/inboxes/:id/addresses", (c) => putAddress(c, false));

addresses.delete("/inboxes/:id/addresses", async (c) => {
  const inbox = await getInboxById(c.env, c.req.param("id"));
  if (!inbox) return err(c, 404, "not_found", "Category not found");
  const body = (await c.req.json().catch(() => null)) as AddressBody;
  const address = typeof body?.address === "string" ? body.address.trim().toLowerCase() : "";
  if (!inbox.forward_to.includes(address)) return err(c, 404, "not_found", "That address isn't on this category.", "address");
  const forward_to = inbox.forward_to.filter((a) => a !== address);
  const modes = { ...inbox.forward_modes };
  delete modes[address];
  await saveAddresses(c.env, inbox, { ...inbox, forward_to, forward_enabled: inbox.forward_enabled && forward_to.length > 0 }, modes);
  await forgetTarget(c.env, inbox.id, emailTargetId(address));
  return c.json({ ok: true });
});

/** Sends a sample email to this one address now, whether or not it is switched on. */
addresses.post("/inboxes/:id/addresses/test", async (c) => {
  const inbox = await getInboxById(c.env, c.req.param("id"));
  const body = (await c.req.json().catch(() => null)) as AddressBody;
  const address = typeof body?.address === "string" ? body.address.trim().toLowerCase() : "";
  if (!inbox || !inbox.forward_to.includes(address)) return err(c, 404, "not_found", "That address isn't on this category.");
  if (!inbox.sender_email && !managedEmail(c.env)) return err(c, 400, "validation", "Choose the address emails are sent from first.", "sender_email");
  const wait = await tooManyTests(c);
  if (wait) return wait;
  const fields: [string, string][] = [["message", "If you can read this, this relay works."]];
  const composed = composeSubmission(inbox, fields, { recordId: "test", origin: new URL(c.req.url).origin, country: null, at: Date.now(), isTest: true, event: null });
  try {
    const submission = { inbox: { id: inbox.id, name: inbox.name }, subject: composed.subject, fields, replyTo: null, origin: new URL(c.req.url).origin, country: null, at: Date.now(), recordId: "test", isTest: true, url: null };
    await sendMail(c.env, { provider: inbox.forward_provider, from: inbox.sender_email, fromName: inbox.sender_name || inbox.name, to: [address], composed, submission });
  } catch (e) {
    return err(c, 502, "delivery_failed", describeError(e).message);
  }
  return c.json({ ok: true });
});
