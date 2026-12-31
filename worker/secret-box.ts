import type { Env } from "./env";
import { b64url, b64urlDecode, getInstanceSecret, hmac, masterKeys, signingSecret } from "./crypto";

/**
 * Encrypts small secrets (connected tokens and keys, relay credentials, signing and Turnstile secrets) before they go into D1.
 *
 * v3 (with the MASTER_KEY Worker secret): the key is derived from the master key, which is never in the database, so a copy of
 * the database alone can't open anything.
 * v2 (without it, and everything sealed before it was set): the key is derived from the instance secret, a random value kept
 * in D1. That keeps values out of the dashboard, logs and ordinary query results, but not from someone holding the whole
 * database. Once MASTER_KEY is set, v2 values still open, and `resealStored` rewrites them as v3.
 *
 * Neither key depends on the dashboard password, so changing the password leaves stored values readable. Removing or
 * changing MASTER_KEY after values were sealed with it makes them unreadable, unless the old one is kept as
 * MASTER_KEY_PREVIOUS until `resealStored` has moved them over.
 */
const enc = new TextEncoder();
const dec = new TextDecoder();
const V2 = "v2:";
const V3 = "v3:";

const keyCache = new Map<string, CryptoKey>();

async function aesKey(secret: string, label: string): Promise<CryptoKey> {
  const id = `${label}\u0000${secret}`;
  const hit = keyCache.get(id);
  if (hit) return hit;
  const raw = await hmac(secret, label);
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  if (keyCache.size > 8) keyCache.clear();
  keyCache.set(id, key);
  return key;
}

const v2Key = async (env: Env) => aesKey(await getInstanceSecret(env), "cmfr-secret-box:v2");
const v3Key = async (env: Env, master: string) => aesKey(await signingSecret(env, master), "postsink-secret-box:v3");

/** Whether a stored value is in one of the sealed formats (anything else is a value from before it was encrypted). */
export const isSealed = (value: string) => value.startsWith(V2) || value.startsWith(V3);

/** `context` (e.g. the settings key) is authenticated, so a value can't be swapped between rows. */
export async function seal(env: Env, plaintext: string, context: string): Promise<string> {
  const { current } = masterKeys(env);
  const key = current ? await v3Key(env, current) : await v2Key(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(context) }, key, enc.encode(plaintext)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return (current ? V3 : V2) + b64url(out);
}

async function open(key: CryptoKey, raw: Uint8Array, context: string): Promise<string | null> {
  try {
    return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: enc.encode(context) }, key, raw.slice(12)));
  } catch {
    return null;
  }
}

/** Returns null when the value can't be opened (tampered, unknown format, or sealed with a master key that isn't set). Never throws. */
export async function unseal(env: Env, sealed: string, context: string): Promise<string | null> {
  try {
    if (!isSealed(sealed)) return null;
    const raw = b64urlDecode(sealed.slice(3));
    if (raw.length < 13) return null;
    if (sealed.startsWith(V2)) return await open(await v2Key(env), raw, context);
    const { current, previous } = masterKeys(env);
    for (const master of [current, previous]) {
      if (!master) continue;
      const opened = await open(await v3Key(env, master), raw, context);
      if (opened !== null) return opened;
    }
    return null;
  } catch {
    return null;
  }
}

/** True when a sealed value should be sealed again: it is v2 while a master key is set, or was opened with the previous master key. */
async function stale(env: Env, sealed: string, context: string): Promise<boolean> {
  const { current } = masterKeys(env);
  if (!current) return false;
  if (sealed.startsWith(V2)) return true;
  if (!sealed.startsWith(V3)) return false;
  return (await open(await v3Key(env, current), b64urlDecode(sealed.slice(3)), context)) === null;
}

/**
 * Seals Turnstile secrets from before they were encrypted and, with MASTER_KEY set, seals again under it every stored value
 * that isn't yet (v2 values, and values from MASTER_KEY_PREVIOUS). A value that can't be opened is left exactly as it is. Works in
 * batches; true when there may be more to do. Safe to run any number of times.
 */
export async function resealStored(env: Env, batch = 50): Promise<boolean> {
  const { current, previous } = masterKeys(env);
  // Values that need it are found in SQL: with a master key every v2 value, and v3 values only while a previous key is set
  // (a rotation). Without one, only Turnstile secrets from before they were encrypted.
  const sealedNeeding = (col: string) => (current ? `(${col} LIKE 'v2:%'${previous ? ` OR ${col} LIKE 'v3:%'` : ""})` : "0");
  let touched = 0;
  const redo = async (value: string, context: string, write: (sealed: string) => Promise<unknown>) => {
    if (!(await stale(env, value, context))) return;
    const plain = await unseal(env, value, context);
    if (plain === null) return; // can't be opened: left exactly as it is
    await write(await seal(env, plain, context));
    touched++;
  };
  /** Pages through `table` in key order, so rows that are already fine never hide the ones after them. */
  const each = async <R extends Record<string, string>>(sql: (after: string) => string, key: keyof R, fn: (r: R) => Promise<void>) => {
    let after = "";
    while (touched < batch) {
      const rows = (await env.DB.prepare(sql("?")).bind(after, 100).all<R>()).results;
      for (const r of rows) await fn(r);
      if (rows.length < 100) return;
      after = rows[rows.length - 1][key];
    }
  };
  if (current) await each<{ key: string; value: string }>((a) => `SELECT key, value FROM settings WHERE ${sealedNeeding("value")} AND key > ${a} ORDER BY key LIMIT ?`, "key", (r) =>
    redo(r.value, r.key, (v) => env.DB.prepare("UPDATE settings SET value = ? WHERE key = ? AND value = ?").bind(v, r.key, r.value).run()));
  if (current) await each<{ id: string; config: string }>((a) => `SELECT id, config FROM destinations WHERE ${sealedNeeding("config")} AND id > ${a} ORDER BY id LIMIT ?`, "id", (r) =>
    redo(r.config, `dest:${r.id}`, (v) => env.DB.prepare("UPDATE destinations SET config = ? WHERE id = ? AND config = ?").bind(v, r.id, r.config).run()));
  const plainTurnstile = "(turnstile_secret <> '' AND turnstile_secret NOT LIKE 'v2:%' AND turnstile_secret NOT LIKE 'v3:%')";
  await each<{ id: string; signing_secret: string; turnstile_secret: string }>(
    (a) => `SELECT id, signing_secret, turnstile_secret FROM mappings WHERE (${sealedNeeding("signing_secret")} OR ${sealedNeeding("turnstile_secret")} OR ${plainTurnstile}) AND id > ${a} ORDER BY id LIMIT ?`,
    "id",
    async (r) => {
      if (isSealed(r.signing_secret)) await redo(r.signing_secret, `signing:${r.id}`, (v) => env.DB.prepare("UPDATE mappings SET signing_secret = ? WHERE id = ? AND signing_secret = ?").bind(v, r.id, r.signing_secret).run());
      if (!r.turnstile_secret) return;
      if (isSealed(r.turnstile_secret)) {
        await redo(r.turnstile_secret, turnstileContext(r.id), (v) => env.DB.prepare("UPDATE mappings SET turnstile_secret = ? WHERE id = ? AND turnstile_secret = ?").bind(v, r.id, r.turnstile_secret).run());
      } else {
        await env.DB.prepare("UPDATE mappings SET turnstile_secret = ? WHERE id = ? AND turnstile_secret = ?").bind(await seal(env, r.turnstile_secret, turnstileContext(r.id)), r.id, r.turnstile_secret).run();
        touched++;
      }
    },
  );
  if (current) await each<{ id: string; signing_secret: string; turnstile_secret: string }>(
    (a) => `SELECT id, signing_secret, turnstile_secret FROM sources WHERE (${sealedNeeding("signing_secret")} OR ${sealedNeeding("turnstile_secret")}) AND id > ${a} ORDER BY id LIMIT ?`,
    "id",
    async (r) => {
      if (isSealed(r.signing_secret)) await redo(r.signing_secret, `source-signing:${r.id}`, (v) => env.DB.prepare("UPDATE sources SET signing_secret = ? WHERE id = ? AND signing_secret = ?").bind(v, r.id, r.signing_secret).run());
      if (isSealed(r.turnstile_secret)) await redo(r.turnstile_secret, `source-turnstile:${r.id}`, (v) => env.DB.prepare("UPDATE sources SET turnstile_secret = ? WHERE id = ? AND turnstile_secret = ?").bind(v, r.id, r.turnstile_secret).run());
    },
  );
  return touched >= batch;
}

// ---- Turnstile secrets --------------------------------------------------------------------

export const turnstileContext = (inboxId: string) => `turnstile:${inboxId}`;

/** Seals an inbox's Turnstile secret for storing ("" stays "", meaning none). */
export const sealTurnstile = async (env: Env, inboxId: string, secret: string) => (secret ? seal(env, secret, turnstileContext(inboxId)) : "");

/** An inbox's Turnstile secret as stored, opened. Values from before they were encrypted are read as they are; null when it can't be opened. */
export async function openTurnstile(env: Env, context: string, stored: string): Promise<string | null> {
  if (!stored) return "";
  return isSealed(stored) ? unseal(env, stored, context) : stored;
}
