import { toHex } from "./crypto";
import type { SigningScheme } from "../shared/types";

/**
 * Signature checks for senders that can't set an `Authorization` header (GitHub, Svix-style providers, your own code that follows
 * the Standard Webhooks spec). Which scheme an inbox expects is stored on the inbox and never inferred from the request, so a
 * caller can't pick the weakest check by choosing which headers to send.
 *
 *  - github:   `X-Hub-Signature-256: sha256=<hex>`, HMAC-SHA256 of the raw body, secret used as UTF-8 text.
 *              Has no timestamp, so a captured request can be replayed.
 *  - standard: `webhook-id`, `webhook-timestamp` (unix seconds), `webhook-signature` ("v1,<base64>" entries separated by spaces).
 *              HMAC-SHA256 of `${id}.${timestamp}.${body}`, key = base64-decoded part of the secret after `whsec_`.
 *              Rejected unless the timestamp is within 5 minutes.
 *  - stripe:   `Stripe-Signature: t=<unix>,v1=<hex>[,v1=…]`. HMAC-SHA256 of `${t}.${body}`, the whole `whsec_…` text is the key.
 *              Rejected unless the timestamp is within 5 minutes.
 *  - hmac_sha256: hex HMAC-SHA256 of the raw body (optionally prefixed `sha256=`) in one of `HMAC_HEADERS`. This is what
 *              Razorpay sends. No timestamp, so a captured request can be replayed.
 */
export const SIGNING_SCHEMES: Exclude<SigningScheme, "">[] = ["github", "standard", "stripe", "hmac_sha256", "shopify"];
export const HMAC_HEADERS = ["x-razorpay-signature", "x-signature-256", "x-signature", "x-webhook-signature"];
export const TIMESTAMP_TOLERANCE_SEC = 300;
/** Signed bodies get a larger cap than plain ones (real GitHub payloads often pass 64 KiB), and they can't be truncated: the signature covers all of it. */
export const SIGNED_MAX_BODY_BYTES = 512 * 1024;

const enc = new TextEncoder();

export function signatureHeaderPresent(scheme: SigningScheme, h: Headers): boolean {
  switch (scheme) {
    case "github": return h.has("x-hub-signature-256");
    case "stripe": return h.has("stripe-signature");
    case "hmac_sha256": return HMAC_HEADERS.some((name) => h.has(name));
    case "shopify": return h.has("x-shopify-hmac-sha256");
    default: return h.has("webhook-signature");
  }
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The HMAC key bytes for a stored secret, or null when the secret isn't valid for the scheme. */
export function keyBytes(scheme: SigningScheme, secret: string): Uint8Array | null {
  if (scheme === "github" || scheme === "hmac_sha256" || scheme === "shopify") return secret ? enc.encode(secret) : null;
  if (scheme === "stripe") return /^whsec_[A-Za-z0-9]{16,}$/.test(secret) ? enc.encode(secret) : null;
  if (!secret.startsWith("whsec_")) return null;
  const k = base64ToBytes(secret.slice(6));
  return k && k.length >= 16 && k.length <= 128 ? k : null;
}

/** A pasted secret is accepted only if it would work. */
export function validSecret(scheme: SigningScheme, secret: string): boolean {
  return secret.length <= 400 && !!keyBytes(scheme, secret);
}

export function generateSigningSecret(scheme: SigningScheme): string {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return scheme === "github" || scheme === "hmac_sha256" ? toHex(raw) : `whsec_${btoa(String.fromCharCode(...raw))}`;
}

export type SignatureResult = { ok: true } | { ok: false; reason: string };

/** `head` followed by the raw body, as the timestamped schemes sign it. */
function prefixed(head: string, body: Uint8Array): Uint8Array {
  const h = enc.encode(head);
  const out = new Uint8Array(h.length + body.length);
  out.set(h);
  out.set(body, h.length);
  return out;
}

/** `crypto.subtle.verify` compares in constant time. */
async function macMatches(key: CryptoKey, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
  return crypto.subtle.verify("HMAC", key, signature, data);
}

export async function verifySignature(scheme: SigningScheme, secret: string, headers: Headers, body: Uint8Array, nowMs = Date.now()): Promise<SignatureResult> {
  const kb = keyBytes(scheme, secret);
  if (!kb) return { ok: false, reason: "The signing secret on this inbox isn't usable. Set it again." };
  const key = await crypto.subtle.importKey("raw", kb, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);

  if (scheme === "github") {
    const m = /^sha256=([0-9a-f]{64})$/i.exec(headers.get("x-hub-signature-256") ?? "");
    const sig = m ? hexToBytes(m[1]) : null;
    if (!sig) return { ok: false, reason: "Malformed X-Hub-Signature-256 header." };
    return (await macMatches(key, sig, body)) ? { ok: true } : { ok: false, reason: "Signature mismatch." };
  }

  if (scheme === "hmac_sha256") {
    const name = HMAC_HEADERS.find((h) => headers.has(h)) ?? "";
    const m = /^(?:sha256=)?([0-9a-f]{64})$/i.exec(headers.get(name) ?? "");
    const sig = m ? hexToBytes(m[1]) : null;
    if (!sig) return { ok: false, reason: "Missing or malformed signature header." };
    return (await macMatches(key, sig, body)) ? { ok: true } : { ok: false, reason: "Signature mismatch." };
  }

  if (scheme === "shopify") {
    const value = headers.get("x-shopify-hmac-sha256") ?? "";
    if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
      return { ok: false, reason: "Missing or malformed X-Shopify-Hmac-SHA256 header." };
    }
    const sig = base64ToBytes(value);
    if (!sig || sig.length !== 32) {
      return { ok: false, reason: "Malformed X-Shopify-Hmac-SHA256 header." };
    }
    return (await macMatches(key, sig, body)) ? { ok: true } : { ok: false, reason: "Signature mismatch." };
  }

  if (scheme === "stripe") {
    const parts = (headers.get("stripe-signature") ?? "").split(",").slice(0, 20).map((p) => p.trim().split("="));
    const t = parts.find(([k]) => k === "t")?.[1] ?? "";
    if (!/^\d{1,12}$/.test(t)) return { ok: false, reason: "Malformed Stripe-Signature header." };
    if (Math.abs(nowMs / 1000 - Number(t)) > TIMESTAMP_TOLERANCE_SEC) return { ok: false, reason: "Timestamp outside the allowed 5 minutes." };
    const signed = prefixed(`${t}.`, body);
    for (const [version, value] of parts) {
      const sig = version === "v1" && value ? hexToBytes(value) : null;
      if (sig && (await macMatches(key, sig, signed))) return { ok: true };
    }
    return { ok: false, reason: "Signature mismatch." };
  }

  const id = headers.get("webhook-id") ?? "";
  const ts = headers.get("webhook-timestamp") ?? "";
  if (!id || !/^\d{1,12}$/.test(ts)) return { ok: false, reason: "Missing or malformed webhook-id / webhook-timestamp." };
  if (Math.abs(nowMs / 1000 - Number(ts)) > TIMESTAMP_TOLERANCE_SEC) return { ok: false, reason: "Timestamp outside the allowed 5 minutes." };
  const signed = prefixed(`${id}.${ts}.`, body);
  // Several signatures can be listed (a sender rotating its secret); any one that matches is enough. Other versions are ignored.
  for (const entry of (headers.get("webhook-signature") ?? "").split(" ").slice(0, 10)) {
    const [version, value] = entry.split(",");
    if (version !== "v1" || !value) continue;
    const sig = base64ToBytes(value);
    if (sig && (await macMatches(key, sig, signed))) return { ok: true };
  }
  return { ok: false, reason: "Signature mismatch." };
}
