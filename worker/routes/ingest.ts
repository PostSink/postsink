import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../env";
import { hashVisitor, sha256Hex } from "../crypto";
import { getInboxBySlug, keySeen } from "../inboxes";
import { originAllowed, requestOrigin } from "../origins";
import { HARD_VALUE_CAP, MAX_BODY_BYTES, MAX_FIELDS, PayloadError, parseEntries, readCapped, toFields, type Fields } from "../payload";
import { keptHeaders, type Received } from "../stored";
import { unwrapGithub } from "../view";
import { openTurnstile, unseal } from "../secret-box";
import { SIGNING_SCHEMES, signatureHeaderPresent, verifySignature } from "../signing";
import { edgeAllows, hit, limitKey } from "../ratelimit";
import { verifyTurnstile } from "../turnstile";
import { acceptMessage, recordMessage, type SubmissionMeta } from "../pipeline";
import { allMatches, countHits, firstMatch, listRules, trapRuleId, checkCode } from "../rules";
import { envelopeFrom } from "../envelope";
import { envFor } from "../shards";
import { limitsFor } from "../bodies";
import { maybeRunMaintenance } from "../maintenance";
import { allowanceSpent, markSpent } from "../allowance";

export const ingest = new Hono<{ Bindings: Env }>();

const MAX_RECORDED_SIGNATURE_FAILURES_PER_HOUR = 30;

type Ctx = Context<{ Bindings: Env }>;

function wantsJson(c: Ctx): boolean {
  const ct = (c.req.header("content-type") ?? "").toLowerCase();
  const accept = (c.req.header("accept") ?? "").toLowerCase();
  return ct.includes("application/json") || accept.includes("application/json") || !accept.includes("text/html");
}

function page(title: string, message: string, ok: boolean): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f6f6;color:#111}
main{background:#fff;border:1px solid #e5e5e5;border-radius:12px;padding:32px 36px;max-width:420px;text-align:center}
h1{font-size:20px;margin:0 0 8px;color:${ok ? "#15803d" : "#b91c1c"}}p{margin:0;color:#555}
@media(prefers-color-scheme:dark){body{background:#111;color:#eee}main{background:#1b1b1b;border-color:#333}p{color:#aaa}}</style>
<main><h1>${esc(title)}</h1><p>${esc(message)}</p></main>`;
}

/** The optional ingest rate-limiting binding (see edgeAllows). */
const withinEdgeLimit = (env: Env, key: string) => edgeAllows(env.INGEST_LIMITER, key);

function corsHeaders(origin: string | null): Record<string, string> {
  return origin
    ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      }
    : { Vary: "Origin" };
}

interface Reply {
  status: number;
  code?: string;
  message?: string;
  data?: Record<string, unknown>;
  headers?: Record<string, string>;
  redirect?: string | null;
}

function reply(c: Ctx, r: Reply): Response {
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...(r.headers ?? {}) };
  const ok = r.status < 400;
  if (ok && r.redirect) return new Response(null, { status: 303, headers: { ...headers, Location: r.redirect } });
  if (wantsJson(c)) {
    const body = ok ? { ok: true, ...(r.data ?? {}) } : { ok: false, error: { code: r.code ?? "error", message: r.message ?? "Request failed" } };
    return new Response(JSON.stringify(body), { status: r.status, headers: { ...headers, "Content-Type": "application/json" } });
  }
  return new Response(page(ok ? "Thanks!" : "Something went wrong", ok ? "Your message has been sent." : (r.message ?? "Request failed"), ok), {
    status: r.status,
    headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
  });
}


/** A key in a header is a send key. A key in the URL (`?key=`, for senders that can't set headers) must be a separate "hook" key. */
function extractKey(c: Ctx): { key: string; via: "header" | "url" } | null {
  const auth = c.req.header("Authorization") ?? "";
  const header = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? c.req.header("X-API-Key");
  if (header) return { key: header, via: "header" };
  const url = c.req.query("key");
  return url ? { key: url, via: "url" } : null;
}

/**
 * Website forms are posted by anyone's browser, and the Origin header is only a browser's word. These keep a stranger with
 * a script from using up an inbox, or (with accounts) the owner's monthly allowance:
 * - one visitor gets at most this many messages a day into one form (what a rule sorts into Spam or turns away doesn't count);
 * - with accounts, all of an account's forms together take at most a tenth of the month's allowance in one day, so a flood
 *   from many addresses costs the owner days of warning rather than the whole month in an afternoon.
 * Turnstile on the form is what stops a determined sender; these only bound the damage.
 */
export const VISITOR_DAILY = 20;
export const FORM_DAY_SHARE = 10;

/** `/v1/in/:id` is the address; `/v1/send/:id` is the original one, which forms already out there keep using. */
const PATHS = ["/in/:slug", "/send/:slug"] as const;

const preflight = async (c: Ctx) => {
  const inbox = await getInboxBySlug(c.env, c.req.param("slug") ?? "");
  const origin = c.req.header("Origin");
  if (!inbox || inbox.mode !== "browser" || !origin || !originAllowed(origin, inbox.allowed_origins)) {
    return new Response(null, { status: 403, headers: { Vary: "Origin" } });
  }
  return new Response(null, { status: 204, headers: corsHeaders(new URL(origin).origin) });
};

const receive = async (c: Ctx) => {
  const startedAt = Date.now();
  c.executionCtx.waitUntil(maybeRunMaintenance(c.env).catch((e) => console.error("maintenance failed", e)));
  const inbox = await getInboxBySlug(c.env, c.req.param("slug") ?? "");
  if (!inbox) return reply(c, { status: 404, code: "not_found", message: "Form not found." });
  // Whatever happens next (storing, relaying) happens on behalf of the inbox's owner.
  const env = await envFor(c.env, inbox._owner);
  /** With accounts: whether the owner's allowance has room to keep one more. */
  const room = (kind: "message" | "spam") => (env.TENANT && env.EXTENSION ? env.EXTENSION.allowance(env, env.TENANT, kind, (work) => c.executionCtx.waitUntil(work)) : Promise.resolve(true));
  if (env.TENANT && (await env.EXTENSION?.readOnly?.(env, env.TENANT))) return reply(c, { status: 410, code: "inbox_closed", message: "This inbox no longer takes messages." });
  const quotaExceeded: Reply = { status: 429, code: "quota_exceeded", message: "This inbox has used up its messages for the month." };
  // An account this isolate already found out of allowance is turned away before anything else is read or counted.
  if (env.TENANT && allowanceSpent(env, env.TENANT)) return reply(c, quotaExceeded);
  // The account's plan, read once for the whole request. Looked up before anything is read: how much may be read depends on it.
  const account = env.TENANT && env.EXTENSION ? await env.EXTENSION.limits(env, env.TENANT) : null;
  const limits = await limitsFor(env, account);
  // Website forms are posted by strangers' browsers and never need to be large. With accounts, the plan's figure is the one.
  const keyLimit = inbox.mode === "browser" && env.TENANT === undefined ? MAX_BODY_BYTES : limits.maxBytes;

  const ip = c.req.header("CF-Connecting-IP") ?? "";
  const country = c.req.header("CF-IPCountry") ?? null;

  // 1) Coarse per-IP flood guard (no D1 involved). Website forms only: services such as GitHub and Stripe deliver everyone's
  // webhooks from the same few addresses. Server inboxes are limited per inbox once the request has authenticated.
  const tooMany: Reply = { status: 429, code: "rate_limited", message: "Too many requests", headers: { "Retry-After": "60" } };
  if (inbox.mode === "browser" && !(await withinEdgeLimit(env, `ip:${limitKey(ip || "unknown")}`))) return reply(c, tooMany);

  // 2) Authenticate the caller according to the inbox's mode.
  let authVia: SubmissionMeta["authVia"];
  let identity: string; // what the per-inbox rate limit is keyed on
  let origin: string | null = null;
  let cors: Record<string, string> = {};
  /** Set when the request was verified by signature: the exact bytes that were signed, parsed afterwards. */
  let signedBody: Uint8Array | null = null;

  if (inbox.mode === "server") {
    const scheme = inbox.signing_scheme;
    if (scheme && signatureHeaderPresent(scheme, c.req.raw.headers)) {
      // A signature header means "check the signature": a failure is final and never falls back to another credential.
      let bytes: Uint8Array;
      try {
        bytes = await readCapped(c.req.raw, limits.signedBytes);
      } catch (e) {
        if (e instanceof PayloadError) return reply(c, { status: e.status, code: e.code, message: e.message });
        throw e;
      }
      const secret = await unseal(env, inbox._signing_secret, `signing:${inbox.id}`);
      const result = secret ? await verifySignature(scheme, secret, c.req.raw.headers, bytes) : { ok: false as const, reason: "The signing secret on this inbox can't be read. Set it again." };
      if (!result.ok) {
        // Its own bucket: forged requests must not be able to use up the allowance of the real sender.
        if (!(await withinEdgeLimit(env, `sigfail:${inbox.id}`))) return reply(c, tooMany);
        // The sender is told no, and the attempt is kept in Spam with the reason so a misconfigured webhook can be diagnosed from the
        // dashboard. What's kept is unverified, so it's capped (an attacker shouldn't be able to fill the database) and never emailed.
        const failures = await hit(env, `sigfail:${inbox.id}`, 3600, MAX_RECORDED_SIGNATURE_FAILURES_PER_HOUR);
        if (failures.count <= MAX_RECORDED_SIGNATURE_FAILURES_PER_HOUR && (await room("spam"))) {
          await recordMessage(env, {
            inbox, status: "filtered", error: { code: "invalid_signature", message: result.reason },
            // Anyone can make these up, so only a modest body is worth keeping; the reason matters more than the body.
            received: { bytes: bytes.length <= MAX_BODY_BYTES ? bytes : new Uint8Array(0), headers: keptHeaders(c.req.raw.headers) },
            meta: { visitorHash: ip ? await hashVisitor(env, ip) : null, country, origin: c.req.header("Origin") ?? null, userAgent: c.req.header("User-Agent") ?? null, authVia: "signature", toR2: limits.r2, startedAt },
          });
        }
        return reply(c, { status: 401, code: "invalid_signature", message: result.reason });
      }
      signedBody = bytes;
    }
  }

  if (signedBody) {
    // Verified by signature above. Signed requests share one rate-limit bucket per inbox (the provider's addresses vary).
    authVia = "signature";
    identity = `sig:${inbox.id}`;
    origin = c.req.header("Origin") ?? null;
  } else if (inbox.mode === "server") {
    const found = extractKey(c);
    if (!found) {
      // A signature on a request to an inbox that doesn't check signatures: say so, rather than asking for a header the sender may not be able to set.
      const unchecked = !inbox.signing_scheme && SIGNING_SCHEMES.some((s) => signatureHeaderPresent(s, c.req.raw.headers));
      const message = unchecked
        ? "This request is signed, but signed webhooks are off for this inbox. Turn them on under Connect."
        : inbox.signing_scheme ? "Sign the request, or send your API key as 'Authorization: Bearer <key>'" : "Send your API key as 'Authorization: Bearer <key>'";
      return reply(c, { status: 401, code: "missing_api_key", message });
    }
    const key = found.key;
    const hash = await sha256Hex(key);
    const row = await env.DB.prepare("SELECT id, mapping_id, revoked_at, scope, last_used_at FROM api_keys WHERE key_hash = ?")
      .bind(hash)
      .first<{ id: string; mapping_id: string; revoked_at: number | null; scope: string; last_used_at: number | null }>();
    if (!row || row.mapping_id !== inbox.id || row.revoked_at) {
      return reply(c, { status: 401, code: "invalid_api_key", message: "Invalid or revoked API key" });
    }
    // A read key can list messages but never add them, and each kind of key works in one place only: header keys never go in a URL.
    const wanted = found.via === "header" ? "send" : "hook";
    if (row.scope !== wanted) {
      return reply(c, { status: 403, code: "wrong_key_scope", message: row.scope === "read" ? "This is a read key. Use a send key to post messages." : found.via === "header" ? "This key is meant for a URL. Send a send key in the Authorization header." : "Only a URL key can be used in the address. Make one in the inbox's Connect tab, under Only a URL." });
    }
    const seen = keySeen(env, row);
    if (seen) c.executionCtx.waitUntil(seen.run());
    authVia = found.via === "url" ? "url_key" : "api_key";
    identity = `key:${row.id}`;
    origin = c.req.header("Origin") ?? null;
  } else {
    origin = requestOrigin(c.req.raw);
    if (!origin || !originAllowed(origin, inbox.allowed_origins)) {
      return reply(c, { status: 403, code: "origin_not_allowed", message: "This website isn't allowed to send messages through this form." });
    }
    cors = corsHeaders(new URL(origin).origin);
    authVia = "origin";
    identity = `ip:${await hashVisitor(env, limitKey(ip || "unknown"))}`; // a /64 for IPv6 (ratelimit.ts)
  }
  const withCors = (r: Reply): Response => reply(c, { ...r, headers: { ...cors, ...(r.headers ?? {}) } });

  // (`mapping_paused` is the public error code from before inboxes were inboxes; sites may already check for it.)
  if (inbox.status === "paused") return withCors({ status: 403, code: "mapping_paused", message: "This form is paused." });

  // An account whose allowance is used up (as its plan read above shows) is turned away before anything is counted.
  const usage = account?.usage;
  const cutoff = usage?.messages_cutoff ?? usage?.messages_limit;
  if (env.TENANT && cutoff != null && usage!.messages_used + (usage!.messages_held ?? 0) >= cutoff) {
    markSpent(env, env.TENANT);
    return withCors(quotaExceeded);
  }

  // 3) Per-inbox rate limits: at the edge first (only requests that got this far count), then the inbox's own setting.
  if (!(await withinEdgeLimit(env, `inbox:${inbox.id}`))) return withCors(tooMany);
  const rl = await hit(env, `rl:${inbox.id}:${identity}`, inbox.rate_limit_window, inbox.rate_limit_max);
  if (rl.count > inbox.rate_limit_max) {
    return withCors({ status: 429, code: "rate_limited", message: "Too many submissions, try again later", headers: { "Retry-After": String(rl.resetIn) } });
  }

  const visitorHash = ip ? await hashVisitor(env, ip) : null;
  const meta: SubmissionMeta = {
    visitorHash,
    country,
    origin: origin ?? null,
    userAgent: c.req.header("User-Agent") ?? null,
    authVia,
    toR2: limits.r2,
    startedAt,
  };

  // 4) Read the body. It is stored exactly as it arrived; parsing it here is only to look at it. Nothing is ever changed.
  let fields: Fields;
  let received: Received;
  let entries: [string, unknown][];
  try {
    received = { bytes: signedBody ?? (await readCapped(c.req.raw, keyLimit)), headers: keptHeaders(c.req.raw.headers) };
    // The relay-loop counter only means something from a backend. A website visitor must not be able to set it.
    if (inbox.mode === "browser") { delete received.headers["x-postsink-hops"]; }
    const { bytes, contentType } = unwrapGithub(received, authVia);
    // A verified payload is bounded by its total size only: one of GitHub's objects can be far longer than a form field.
    ({ entries } = await parseEntries(bytes, contentType));
    fields = toFields(entries, signedBody ? limits.signedBytes : Math.max(HARD_VALUE_CAP, limits.r2 ? keyLimit : 0), MAX_FIELDS);
  } catch (e) {
    if (e instanceof PayloadError) return withCors({ status: e.status, code: e.code, message: e.message });
    throw e;
  }

  // Control fields are for PostSink: rules on `body.*` don't see them and the message doesn't show them (view.ts).
  const take = (name: string): string => {
    const i = fields.findIndex(([k]) => k.toLowerCase() === name.toLowerCase());
    if (i < 0) return "";
    const v = fields[i][1];
    fields = fields.filter((_, j) => j !== i);
    return v;
  };
  const turnstileToken = take("cf-turnstile-response");
  const redirectRaw = take("_redirect");
  // The spam trap is a rule's business; it is only left out of "was anything sent at all".
  if (inbox.honeypot_field) take(inbox.honeypot_field);

  let redirect: string | null = null;
  if (redirectRaw && inbox.mode === "browser") {
    try {
      const u = new URL(redirectRaw);
      if (originAllowed(u.origin, inbox.allowed_origins)) redirect = u.toString();
    } catch {
      /* ignore bad redirect */
    }
  }
  // The original address has always answered 200 and sites may check for exactly that.
  const created = new URL(c.req.url).pathname.startsWith("/v1/in/") ? 201 : 200;
  const success = (data: Record<string, unknown>) => withCors({ status: created, data, redirect });

  // 5) Turnstile (browser inboxes with a secret configured).
  if (inbox.mode === "browser" && inbox._turnstile_secret) {
    // Stored sealed. One that can't be opened turns everyone away rather than letting the form go unchecked.
    const secret = await openTurnstile(env, inbox.id, inbox._turnstile_secret);
    if (!secret) return withCors({ status: 403, code: "captcha_failed", message: "Human verification isn't working on this form. Its owner needs to set the Turnstile secret again." });
    if (!(await verifyTurnstile(secret, turnstileToken, ip))) {
      return withCors({ status: 403, code: "captcha_failed", message: "Human verification failed" });
    }
  }

  // 6) The inbox's rules, which see the request as it arrived: every header, and every field before any is taken out.
  const rules = await listRules(env, inbox.id, true);
  const envelope = envelopeFrom({
    entries, bytes: received.bytes, headers: Object.fromEntries(c.req.raw.headers), country: (c.req.raw.cf?.country as string | undefined) ?? country,
    ip: ip || null, auth: authVia, trap: inbox.honeypot_field,
  });

  // Stage 1, drop: nothing is saved, counted or relayed. By default the sender can't tell it from success.
  const drop = firstMatch(rules, "drop", envelope);
  if (drop) {
    await env.DB.batch([env.DB.prepare("UPDATE mappings SET dropped_count = dropped_count + 1 WHERE id = ?").bind(inbox.id), ...countHits(env, [drop])]);
    return inbox.drop_response === "forbid" ? withCors({ status: 403, code: "rejected", message: "Submission rejected" }) : success({ id: crypto.randomUUID() });
  }

  // Stage 2, checks: is what the inbox asks for there? If not the sender is told why, and a copy is kept in Spam.
  const failed = firstMatch(rules, "check", envelope);
  const refusal = failed?.action.type === "reject"
    ? { code: checkCode(failed), message: failed.action.message }
    : fields.every(([, v]) => !v.trim()) ? { code: "empty_payload", message: "Submission is empty" } : null;
  if (refusal) {
    if (await room("spam")) await recordMessage(env, { inbox, status: "filtered", received, meta, error: refusal }, failed ? [failed] : []);
    return withCors({ status: 422, ...refusal });
  }

  // Stage 3, spam or archive: saved, never relayed.
  const sort = firstMatch(rules, "categorize", envelope);
  if (sort?.action.type === "spam") {
    // The spam trap is counted apart from the rest (Insights shows both).
    const why = sort.id === trapRuleId(inbox.id) && sort.conditions.every((x) => x.field === `body.${inbox.honeypot_field}`)
      ? { status: "honeypot" as const, error: { code: "honeypot", message: "Honeypot field was filled" } }
      : { status: "filtered" as const, error: { code: "rule", message: `Matched the rule “${sort.name}”.` } };
    if (await room("spam")) await recordMessage(env, { inbox, received, meta, ...why }, [sort]);
    return success({ id: crypto.randomUUID() });
  }

  // 7) Daily cap keeps floods that slip past the other checks from filling the inbox (and the forwarding addresses).
  if (inbox.daily_limit > 0) {
    const day = await hit(env, `day:${inbox.id}`, 86400, inbox.daily_limit);
    if (day.count > inbox.daily_limit) {
      return withCors({ status: 429, code: "daily_limit", message: "Daily submission limit reached", headers: { "Retry-After": String(day.resetIn) } });
    }
  }

  if (inbox.mode === "browser") {
    const today = await hit(env, `vday:${inbox.id}:${identity}`, 86400, VISITOR_DAILY);
    if (today.count > VISITOR_DAILY) {
      return withCors({ status: 429, code: "visitor_daily_limit", message: "You've sent this form a lot today. Try again tomorrow.", headers: { "Retry-After": String(today.resetIn) } });
    }
    const monthly = usage?.messages_limit ?? null;
    if (monthly) {
      const cap = Math.max(VISITOR_DAILY, Math.ceil(monthly / FORM_DAY_SHARE));
      const forms = await hit(env, `fday:${env.TENANT}`, 86400, cap);
      if (forms.count > cap) {
        return withCors({ status: 429, code: "daily_limit", message: "Daily submission limit reached", headers: { "Retry-After": String(forms.resetIn) } });
      }
    }
  }

  const roomFor = await room("message");
  if (!roomFor) {
    if (env.TENANT) markSpent(env, env.TENANT);
    return withCors(quotaExceeded);
  }
  // Past the allowance, the account's service keeps it for later: the sender is told it arrived, and nothing else happens yet.
  if (roomFor === "hold") return success({ id: await recordMessage(env, { inbox, status: "received", held: true, received, meta }) });

  if (sort) {
    const id = await recordMessage(env, { inbox, status: "received", archived: true, received, meta }, [sort]);
    return success({ id });
  }

  // 8) Store it, with its relays (stage 4 decides which). That is what the sender is told about: once it's in the inbox,
  // the message is safe.
  const relayRules = allMatches(rules, "relay", envelope);
  const accepted = await acceptMessage(env, inbox, received, meta, new URL(c.req.url).origin, { relayRules });

  // 9) Relaying happens after the response. A failure is recorded on the message (shown in the dashboard) and retried,
  // never turned into an error for the sender who already got through.
  c.executionCtx.waitUntil(accepted.relay());
  return success({ id: accepted.id });
};

for (const path of PATHS) {
  ingest.options(path, preflight);
  ingest.post(path, receive);
  ingest.all(path, (c) => reply(c, { status: 405, code: "method_not_allowed", message: "Use POST", headers: { Allow: "POST, OPTIONS" } }));
}

