import type { Env } from "./env";

/** Instance-level key/value settings stored in D1 (`settings` table). */
export async function getSetting(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function setSetting(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  )
    .bind(key, value, Date.now())
    .run();
}

/** With accounts, each one has its own copy of the settings below. */
export const settingKey = (env: Env, key: string): string => (env.TENANT === undefined ? key : `u:${env.TENANT}:${key}`);

const RETENTION_KEY = "default_retention_days";
export const DEFAULT_RETENTION = 90;

/** Days to keep message records (0 = forever): dashboard setting, else the optional env var, else 90. */
export async function getDefaultRetention(env: Env): Promise<number> {
  const stored = await getSetting(env, settingKey(env, RETENTION_KEY));
  const raw = stored ?? env.DEFAULT_RETENTION_DAYS;
  if (raw === null || raw === undefined || String(raw).trim() === "") return DEFAULT_RETENTION;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_RETENTION;
}

/** The default the dashboard has saved, or null if none has been: with accounts, an unset default means the plan's own. */
export async function getSavedRetention(env: Env): Promise<number | null> {
  const stored = await getSetting(env, settingKey(env, RETENTION_KEY));
  if (stored === null || stored.trim() === "") return null;
  const n = Number(stored);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

export async function setDefaultRetention(env: Env, days: number): Promise<void> {
  await setSetting(env, settingKey(env, RETENTION_KEY), String(days));
}

/** Self-hosted: whether large messages go to the bound R2 bucket. */
export const getUseR2 = async (env: Env): Promise<boolean> => (await getSetting(env, settingKey(env, "use_r2"))) === "1";
export const setUseR2 = (env: Env, on: boolean): Promise<void> => setSetting(env, settingKey(env, "use_r2"), on ? "1" : "0");
