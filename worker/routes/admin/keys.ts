// An inbox's API keys and signing secret.

import { seal } from "../../secret-box";
import { generateSigningSecret, validSecret } from "../../signing";
import { SIGNING_SCHEMES } from "../../signing";
import { Hono } from "hono";
import type { Env } from "../../env";
import type { KeyScope } from "../../../shared/types";
import { getInboxById, ownedBy, ownedMessages } from "../../inboxes";
import { err, notIncluded, createKey } from "./shared";

export const keys = new Hono<{ Bindings: Env }>();


keys.post("/inboxes/:id/keys", async (c) => {
  const m = await getInboxById(c.env, c.req.param("id"));
  if (!m) return err(c, 404, "not_found", "Category not found");
  const body = (await c.req.json().catch(() => null)) as { name?: unknown; scope?: unknown } | null;
  const scope: KeyScope = body?.scope === "read" ? "read" : body?.scope === "hook" ? "hook" : "send";
  // A website form is posted to straight from visitors' browsers; only read keys make sense for it.
  if (scope !== "read" && m.mode === "browser") return err(c, 400, "validation", "Website categories are posted to from the browser and don't use send keys. Create a read key instead.", "scope");
  if (scope !== "read" && m.one) return err(c, 400, "validation", "Add a source for whatever posts here: its key comes with it. Only read keys are made on their own.", "scope");
  const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim() : scope === "read" ? "Read key" : scope === "hook" ? "URL key" : "API key";
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE mapping_id = ? AND revoked_at IS NULL").bind(m.id).first<{ n: number }>();
  if ((count?.n ?? 0) >= 10) return err(c, 400, "too_many_keys", "Revoke an unused key first (max 10 active keys per category).");
  const key = await createKey(c.env, m.id, name, scope);
  return c.json({ ok: true, api_key: key }, 201);
});

/** Signed webhooks. Set (paste) or generate a secret; a generated one is returned once, never again. */
keys.put("/inboxes/:id/signing", async (c) => {
  const m = await getInboxById(c.env, c.req.param("id"));
  if (!m) return err(c, 404, "not_found", "Category not found");
  if (m.one) return err(c, 400, "validation", "Add a source for the service that signs its requests.", "scheme");
  if (m.mode !== "server") return err(c, 400, "validation", "Signed webhooks are for categories that use secret keys.", "scheme");
  const body = (await c.req.json().catch(() => null)) as { scheme?: unknown; secret?: unknown } | null;
  const scheme = body?.scheme;
  const known = SIGNING_SCHEMES.find((s) => s === scheme);
  if (!known) return err(c, 400, "validation", `scheme must be one of ${SIGNING_SCHEMES.join(", ")}.`, "scheme");
  const refused = await notIncluded(c, "signing");
  if (refused) return refused;
  const pasted = typeof body?.secret === "string" ? body.secret.trim() : "";
  // Stripe makes its own secret: there is nothing to generate on this side.
  if (!pasted && known === "stripe") return err(c, 400, "validation", "Paste the signing secret Stripe shows for the endpoint (whsec_…).", "secret");
  if (pasted && !validSecret(known, pasted)) return err(c, 400, "validation", known === "standard" ? "That isn't a valid signing secret. It should look like whsec_ followed by base64." : known === "stripe" ? "That isn't a Stripe signing secret. It starts with whsec_." : "That secret isn't usable.", "secret");
  const secret = pasted || generateSigningSecret(known);
  const mine = ownedBy(c.env);
  await c.env.DB.prepare(`UPDATE mappings SET signing_scheme = ?, signing_secret = ?, updated_at = ? WHERE id = ? AND ${mine.sql}`)
    .bind(known, await seal(c.env, secret, `signing:${m.id}`), Date.now(), m.id, ...mine.args)
    .run();
  return c.json({ ok: true, ...(pasted ? {} : { secret }) });
});

keys.delete("/inboxes/:id/signing", async (c) => {
  const mine = ownedBy(c.env);
  await c.env.DB.prepare(`UPDATE mappings SET signing_scheme = '', signing_secret = '', updated_at = ? WHERE id = ? AND ${mine.sql}`).bind(Date.now(), c.req.param("id"), ...mine.args).run();
  return c.json({ ok: true });
});

keys.delete("/inboxes/:id/keys/:keyId", async (c) => {
  const theirs = ownedMessages(c.env);
  await c.env.DB.prepare(`UPDATE api_keys SET revoked_at = ? WHERE id = ? AND mapping_id = ? AND revoked_at IS NULL AND ${theirs.sql}`)
    .bind(Date.now(), c.req.param("keyId"), c.req.param("id"), ...theirs.args)
    .run();
  return c.json({ ok: true });
});
