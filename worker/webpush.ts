// Sending a notification to a browser with the Web Push standard: no Firebase or other account, in every modern browser
// (Chrome, Edge, Firefox, Safari on the Mac, and Safari on an iPhone or iPad once PostSink is added to the Home Screen).
//
// The browser gives us an endpoint at its own push service and two keys. A push is encrypted for those keys (RFC 8291,
// `aes128gcm`) and signed with this deployment's VAPID key (RFC 8292), which is made the first time it is needed and kept
// sealed in D1, so there is nothing to set up.

import type { Env } from "./env";
import { b64url, b64urlDecode } from "./crypto";
import { seal, unseal } from "./secret-box";

const enc = new TextEncoder();

/** The push services browsers use. A subscription elsewhere is refused, so the Worker never posts to an address someone made up. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^(.+\.)?push\.apple\.com$/, /^.+\.notify\.windows\.com$/];

export function isPushEndpoint(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 1024) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

/** A browser's public key (an uncompressed P-256 point) and its 16-byte auth secret, as the browser gives them. */
export function isPushKeys(p256dh: unknown, auth: unknown): p256dh is string {
  try {
    if (typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 128 || auth.length > 64) return false;
    const point = b64urlDecode(p256dh);
    return point.length === 65 && point[0] === 4 && b64urlDecode(auth).length === 16;
  } catch {
    return false;
  }
}

// ---- the VAPID key ---------------------------------------------------------------------------

/** One key for the whole deployment (with accounts too): browsers tie a subscription to the key it was made with. */
const VAPID_KEY = "webpush_vapid";

export interface Vapid { privateKey: CryptoKey; publicKey: string }

let vapid: { sealed: string; key: Vapid } | null = null;

async function openVapid(env: Env, sealed: string): Promise<Vapid | null> {
  if (vapid?.sealed === sealed) return vapid.key;
  const json = await unseal(env, sealed, VAPID_KEY);
  if (!json) return null;
  const jwk = JSON.parse(json) as JsonWebKey;
  const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const key = { privateKey, publicKey: b64url(rawPoint(jwk)) };
  vapid = { sealed, key };
  return key;
}

const rawPoint = (jwk: JsonWebKey) => {
  const out = new Uint8Array(65);
  out[0] = 4;
  out.set(b64urlDecode(jwk.x!), 1);
  out.set(b64urlDecode(jwk.y!), 33);
  return out;
};

let own: { from: string; key: Vapid } | null = null;

/**
 * A key of one's own, from the `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` secrets, in the form `npx web-push generate-vapid-keys`
 * prints. Both or neither; a pair that doesn't load is reported and the stored key is used instead.
 */
async function ownVapid(env: Env): Promise<Vapid | null> {
  const pub = env.VAPID_PUBLIC_KEY?.trim();
  const priv = env.VAPID_PRIVATE_KEY?.trim();
  if (!pub || !priv) return null;
  if (own?.from === `${pub}.${priv}`) return own.key;
  try {
    const point = b64urlDecode(pub);
    if (point.length !== 65 || point[0] !== 4) throw new Error("VAPID_PUBLIC_KEY isn't a P-256 public key");
    const jwk = { kty: "EC", crv: "P-256", d: priv, x: b64url(point.slice(1, 33)), y: b64url(point.slice(33)) };
    const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    own = { from: `${pub}.${priv}`, key: { privateKey, publicKey: b64url(point) } };
    return own.key;
  } catch (e) {
    console.error("VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY can't be used; using the key PostSink made", e);
    return null;
  }
}

/**
 * This deployment's VAPID key: the secrets' if they are set, otherwise one made on first use. Two first requests at once can't end up with different keys: only the first
 * write is kept, and both read it back. A key that no longer opens (MASTER_KEY lost) is replaced: browsers subscribe again.
 */
export async function vapidKey(env: Env): Promise<Vapid> {
  const own = await ownVapid(env);
  if (own) return own;
  // One key for the deployment, in the main database whichever shard the account is on (shards.ts).
  const db = env.MAIN_DB ?? env.DB;
  const read = () => db.prepare("SELECT value FROM settings WHERE key = ?").bind(VAPID_KEY).first<{ value: string }>();
  const stored = await read();
  const opened = stored && (await openVapid(env, stored.value));
  if (opened) return opened;
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const sealed = await seal(env, JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)), VAPID_KEY);
  if (stored) await db.prepare("UPDATE settings SET value = ?, updated_at = ? WHERE key = ? AND value = ?").bind(sealed, Date.now(), VAPID_KEY, stored.value).run();
  else await db.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)").bind(VAPID_KEY, sealed, Date.now()).run();
  const now = await read();
  const key = now && (await openVapid(env, now.value));
  if (!key) throw new Error("The push key couldn't be kept");
  return key;
}

/** The `Authorization` header for one push service, good for 12 hours. `contact` is where its operator can reach the sender. */
async function vapidHeader(key: Vapid, endpoint: string, contact: string): Promise<string> {
  const json = (v: object) => b64url(enc.encode(JSON.stringify(v)));
  const claim = `${json({ typ: "JWT", alg: "ES256" })}.${json({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact })}`;
  // WebCrypto's ECDSA signature is already the raw r ‖ s a JWT wants.
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, enc.encode(claim));
  return `vapid t=${claim}.${b64url(signature)}, k=${key.publicKey}`;
}

// ---- encrypting a push (RFC 8291) -----------------------------------------------------------

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** The sender's side of one push: a fresh key pair and salt, unless a test gives them. */
export interface Ephemeral { pair: CryptoKeyPair; salt: Uint8Array }

/** The body of a push for a browser's keys: the `aes128gcm` header, then the payload in one record. */
export async function encryptPush(payload: Uint8Array, p256dh: string, auth: string, ephemeral?: Ephemeral): Promise<Uint8Array> {
  const uaPublic = b64urlDecode(p256dh);
  const pair = ephemeral?.pair ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const salt = ephemeral?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const theirs = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirs } as unknown as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256));
  const ikm = await hkdf(b64urlDecode(auth), shared, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // One record, so the padding is just its delimiter.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const header = new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  return concat(header, asPublic, sealed);
}

// ---- sending ---------------------------------------------------------------------------------

export interface Subscription { endpoint: string; p256dh: string; auth: string }

/** What the service worker (public/sw.js) shows. */
export interface Notice {
  title: string;
  body: string;
  /** Replaces an earlier notification with the same tag, so one message shows once. */
  tag: string;
  /** The dashboard page a tap opens. */
  url: string;
}

/** `gone`: the browser unsubscribed, or was reset, so this subscription will never work again. */
/** `key` is `vapidKey`'s, looked up once for a batch of pushes rather than for each. */
export async function sendPush(key: Vapid, sub: Subscription, notice: Notice, contact: string): Promise<"sent" | "gone" | "failed"> {
  const body = await encryptPush(enc.encode(JSON.stringify(notice)), sub.p256dh, sub.auth);
  // A push service collapses waiting pushes with the same topic (at most 32 URL-safe characters).
  const topic = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(notice.tag)))).slice(0, 32);
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: { authorization: await vapidHeader(key, sub.endpoint, contact), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: "high", topic },
    body,
  });
  if (res.ok) return "sent";
  if (res.status === 404 || res.status === 410) return "gone";
  console.error("push failed", res.status, (await res.text().catch(() => "")).slice(0, 300));
  return "failed";
}
