import type { Env } from "./env";

const enc = new TextEncoder();

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

export function b64url(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(input)));
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function uuid(): string {
  return crypto.randomUUID();
}

/** Constant-time string comparison (hashes both sides first so lengths never leak). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function hmac(keyBytes: Uint8Array | string, data: string | Uint8Array): Promise<ArrayBuffer> {
  const raw = typeof keyBytes === "string" ? enc.encode(keyBytes) : keyBytes;
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, typeof data === "string" ? enc.encode(data) : data);
}

// ---- instance signing secret (generated once, stored in D1) -------------------------------

let cachedSecret: string | null = null;

export async function getInstanceSecret(env: Env): Promise<string> {
  if (cachedSecret) return cachedSecret;
  // Always the main database's: every shard's stored secrets are sealed with the same one (shards.ts).
  const db = env.MAIN_DB ?? env.DB;
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'instance_secret'").first<{ value: string }>();
  if (row) return (cachedSecret = row.value);
  // INSERT OR IGNORE so concurrent first requests converge on one value.
  await db.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('instance_secret', ?, ?)")
    .bind(randomToken(32), Date.now())
    .run();
  const again = await db.prepare("SELECT value FROM settings WHERE key = 'instance_secret'").first<{ value: string }>();
  return (cachedSecret = again!.value);
}

// ---- the master key (a Worker secret, never stored in D1) ----------------------------------

/**
 * MASTER_KEY, when set, is what signs dashboard sessions and encrypts stored credentials. It lives only in the Worker's
 * secrets, so a copy of the database (an export, a leaked read token) no longer holds the key to its own secrets.
 * MASTER_KEY_PREVIOUS is the one before, while a rotation finishes: stored values are still opened with it and sealed again
 * with the new one (secret-box.ts). Without either, the instance secret in D1 is used, as before.
 */
export function masterKeys(env: Env): { current: string | null; previous: string | null } {
  const clean = (v: string | undefined) => (v ?? "").trim() || null;
  return { current: clean(env.MASTER_KEY), previous: clean(env.MASTER_KEY_PREVIOUS) };
}

const rootCache = new Map<string, string>();

/** The secret sessions are signed with: the master key mixed with this instance's secret, or the instance secret alone. */
export async function signingSecret(env: Env, master = masterKeys(env).current): Promise<string> {
  const instance = await getInstanceSecret(env);
  if (!master) return instance;
  const id = `${master}\u0000${instance}`;
  let root = rootCache.get(id);
  if (!root) {
    root = toHex(await hmac(master, "postsink-root:" + instance));
    rootCache.clear();
    rootCache.set(id, root);
  }
  return root;
}

/** Stable, non-reversible visitor identifier: HMAC(ip) truncated. Raw IPs are never stored. */
export async function hashVisitor(env: Env, ip: string): Promise<string> {
  const secret = await getInstanceSecret(env);
  return toHex(await hmac(secret, "visitor:" + ip)).slice(0, 16);
}
