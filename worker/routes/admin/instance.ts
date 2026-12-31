// What the dashboard shows about this instance, and its settings.

import { Hono } from "hono";
import type { Env } from "../../env";
import type { InstanceInfo } from "../../../shared/types";
import { VERSION } from "../../env";
import { adminPassword, authState } from "../../auth";
import { ownedBy } from "../../inboxes";
import { DESTINATION_TYPES } from "../../destinations";
import { getDefaultRetention, getSavedRetention, setDefaultRetention, getUseR2, setUseR2 } from "../../settings";
import { providerConfigured } from "../../sender-setup";
import { resendStatus } from "../../resend-api";
import { limitsFor } from "../../bodies";
import { err } from "./shared";

export const instance = new Hono<{ Bindings: Env }>();

instance.get("/instance", async (c) => {
  const env = c.env;
  const mine = ownedBy(env);
  const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM categories WHERE inbox_id IN (SELECT id FROM mappings WHERE ${mine.sql})`).bind(...mine.args).first<{ n: number }>();
  const mode = (await authState(env)).mode;
  const usage = env.TENANT === undefined ? undefined : (await env.EXTENSION?.limits(env, env.TENANT))?.usage;
  const exportRefused = env.TENANT === undefined ? null : await env.EXTENSION?.refusal?.(env, env.TENANT, "export");
  const readOnly = env.TENANT === undefined ? null : await env.EXTENSION?.readOnly?.(env, env.TENANT);
  const refused: Record<string, string> = {};
  if (env.TENANT !== undefined && env.EXTENSION?.refusal) {
    for (const feature of ["signing", "replay", "email", ...DESTINATION_TYPES.map((t) => `relay:${t}` as const)] as const) {
      const why = await env.EXTENSION.refusal(env, env.TENANT, feature);
      if (why) refused[feature] = why;
    }
  }
  // One owner chooses whether to use R2. An account gets it, or not, with its limits.
  const sizes = await limitsFor(env);
  const storage = { r2_available: !!env.BUCKET && env.TENANT === undefined, r2_enabled: env.TENANT === undefined && (await getUseR2(env)), max_message_bytes: sizes.maxBytes, max_signed_bytes: sizes.signedBytes };
  const info: InstanceInfo = {
    storage,
    auth_mode: mode === "setup" ? "password" : mode,
    ...(usage ? { usage } : {}),
    ...(readOnly ? { read_only: readOnly } : {}),
    ...(exportRefused ? { export_refused: exportRefused } : {}),
    ...(Object.keys(refused).length ? { refused } : {}),
    ...(mode === "password" || mode === "setup" ? { admin_password: adminPassword(env).status } : {}),
    base_url: new URL(c.req.url).origin,
    sign_out_everywhere: mode === "password" || (mode === "accounts" && !!env.EXTENSION?.signOutEverywhere),
    post_base: env.INGEST_HOST ? `https://${env.INGEST_HOST.toLowerCase()}` : `${new URL(c.req.url).origin}/inbox`,
    // With a plan, nothing saved (or 0, forever) means the plan's own retention, which is what its purge keeps.
    default_retention_days: usage?.retention_limit_days ? Math.min(usage.retention_limit_days, (await getSavedRetention(env)) || usage.retention_limit_days) : await getDefaultRetention(env),
    email: { managed: !!env.EXTENSION?.email, ...(env.EXTENSION?.email?.from ? { from: env.EXTENSION.email.from(env) } : {}) },
    cloudflare: { configured: !env.EXTENSION && (await providerConfigured(env, "cloudflare")) },
    resend: await resendStatus(env),
    inboxes: count?.n ?? 0,
  };
  return c.json({ ok: true, instance: info, version: VERSION });
});

// ---- instance settings ---------------------------------------------------------------------

instance.put("/settings", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { default_retention_days?: unknown; use_r2?: unknown } | null;
  if (body?.default_retention_days === undefined && body?.use_r2 === undefined) return err(c, 400, "nothing_to_save", "Nothing to save.");
  if (body.use_r2 !== undefined) {
    if (c.env.TENANT !== undefined) return err(c, 400, "not_yours", "Storage comes with your plan.", "use_r2");
    if (typeof body.use_r2 !== "boolean") return err(c, 400, "validation", "use_r2 must be true or false.", "use_r2");
    if (body.use_r2 && !c.env.BUCKET) return err(c, 400, "no_bucket", "Bind an R2 bucket named BUCKET to this Worker first.", "use_r2");
    await setUseR2(c.env, body.use_r2);
  }
  if (body.default_retention_days !== undefined) {
    const days = body.default_retention_days;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > 3650) {
      return err(c, 400, "invalid_retention", "Retention must be a whole number of days between 0 (keep forever) and 3650", "default_retention_days");
    }
    const limit = c.env.TENANT === undefined ? null : ((await c.env.EXTENSION?.limits(c.env, c.env.TENANT))?.usage.retention_limit_days ?? null);
    if (limit !== null && (days === 0 || days > limit)) return err(c, 400, "invalid_retention", `Your plan keeps messages for up to ${limit} days.`, "default_retention_days");
    await setDefaultRetention(c.env, days);
  }
  return c.json({ ok: true });
});
