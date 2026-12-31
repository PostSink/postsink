import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../env";
import { hashVisitor, sha256Hex } from "../crypto";
import { getInboxBySlug, keySeen, type InternalInbox } from "../inboxes";
import { originAllowed, requestOrigin } from "../origins";
import { HARD_VALUE_CAP, MAX_BODY_BYTES, MAX_FIELDS, PayloadError, parseEntries, readCapped, toFields, type Fields } from "../payload";
import { keptHeaders, type Received } from "../stored";
import { unwrapGithub } from "../view";
import { openTurnstile, unseal } from "../secret-box";
import { SIGNING_SCHEMES, signatureHeaderPresent, verifySignature } from "../signing";
import { edgeAllows, hit, limitKey } from "../ratelimit";
import { verifyTurnstile } from "../turnstile";
import { acceptMessage, recordMessage, type SubmissionMeta } from "../pipeline";
import { allMatches, asksWho, countHits, firstMatch, labelsOf, listRules, sorting, trapRuleId, checkCode } from "../rules";
import { asSource, listSources, sourceSeen, sourcesOfOlder, type InternalSource } from "../sources";
import { appliesTo } from "../../shared/rules";
import { schemeOf } from "../../shared/sources";
import { envelopeFrom } from "../envelope";
import type { Rule } from "../../shared/rules";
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

/** What an inbox lets in. An older one is read off its own settings. */
const sourcesFor = async (env: Env, inbox: InternalInbox): Promise<InternalSource[]> => (inbox.one ? listSources(env, inbox.id) : sourcesOfOlder(inbox));
const ofWebsite = (sources: InternalSource[], origin: string) => sources.filter((s) => s.type === "website" && originAllowed(origin, s.allowed_origins)).sort((a, b) => Number(b.enabled) - Number(a.enabled))[0];
const websiteFor = async (env: Env, inbox: InternalInbox, origin: string) => ofWebsite(await sourcesFor(await envFor(env, inbox._owner), inbox), origin);

const preflight = async (c: Ctx) => {
  const inbox = await getInboxBySlug(c.env, c.req.param("slug") ?? "");
  const origin = c.req.header("Origin");
  if (!inbox || !origin || !(await websiteFor(c.env, inbox, origin))) {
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
  const sources = await sourcesFor(env, inbox);

  const ip = c.req.header("CF-Connecting-IP") ?? "";
  const country = c.req.header("CF-IPCountry") ?? null;
  const visitorHash = ip ? await hashVisitor(env, ip) : null;
  const headers = c.req.raw.headers;

  // 1) How this request says who it is from: a signature one of the sources checks, a key, or being a website's form. That is only
  // a claim until step 3, and it is settled here once: a request never gets to try another way in when the one it chose fails.
  const signed = sources.filter((s) => schemeOf(s.type) && signatureHeaderPresent(schemeOf(s.type), headers));
  const websites = sources.some((s) => s.type === "website");
  const key = signed.length || !(inbox.one || inbox.mode === "server") ? null : extractKey(c);
  const from = requestOrigin(c.req.raw);
  const claim: "signature" | "key" | "website" = signed.length ? "signature" : key || !websites || (inbox.one && !from) ? "key" : "website";
  // Website forms are posted by strangers' browsers and never need to be large. With accounts, the plan's figure is the one.
  const mostBytes = claim === "signature" ? limits.signedBytes : claim === "website" && env.TENANT === undefined ? MAX_BODY_BYTES : limits.maxBytes;

  // Coarse per-IP flood guard (no D1 involved). Services such as GitHub and Stripe deliver everyone's webhooks from the same few
  // addresses, so those are counted per inbox too; an older server inbox is only limited once the request has authenticated.
  const tooMany: Reply = { status: 429, code: "rate_limited", message: "Too many requests", headers: { "Retry-After": "60" } };
  const sender = limitKey(ip || "unknown");
  if (claim === "website" ? !(await withinEdgeLimit(env, `ip:${sender}`)) : inbox.one && !(await withinEdgeLimit(env, `pre:${inbox.id}:${sender}`))) return reply(c, tooMany);

  let sent: InternalSource | undefined;
  let origin: string | null = null;
  let cors: Record<string, string> = {};
  if (claim === "website") {
    sent = from ? ofWebsite(sources, from) : undefined;
    if (!sent) return reply(c, { status: 403, code: "origin_not_allowed", message: "This website isn't allowed to send messages through this form." });
    origin = from;
    cors = corsHeaders(new URL(from!).origin);
  }
  const withCors = (r: Reply): Response => reply(c, { ...r, headers: { ...cors, ...(r.headers ?? {}) } });


  /** The body, read once. A larger one, or one that can't be read as what it says it is, throws. */
  let bytes: Uint8Array | null = null;
  const body = async () => (bytes ??= await readCapped(c.req.raw, mostBytes));
  /** What rules look at. `authVia` and the source are null while they are only claimed. */
  const envelopeOf = (entries: [string, unknown][], raw: Uint8Array, who: { auth: string | null; source: string | null; trap: string }, categories?: string[]) => envelopeFrom({
    entries, bytes: raw, headers: Object.fromEntries(headers), country: (c.req.raw.cf?.country as string | undefined) ?? country,
    ip: ip || null, visitor: visitorHash, ...who, categories,
  });
  const allRules = inbox.one ? await listRules(env, inbox.id, true) : null;
  const dropped = async (rule: Rule, redirect: string | null) => {
    await env.DB.batch([env.DB.prepare("UPDATE mappings SET dropped_count = dropped_count + 1 WHERE id = ?").bind(inbox.id), ...countHits(env, [rule])]);
    return inbox.drop_response === "forbid" ? withCors({ status: 403, code: "rejected", message: "Submission rejected" }) : withCors({ status: created, data: { id: crypto.randomUUID() }, redirect });
  };
  // The original address has always answered 200 and sites may check for exactly that.
  const created = new URL(c.req.url).pathname.startsWith("/v1/in/") ? 201 : 200;

  // 2) Stage 1, drop, before any secret is checked: what is unwanted costs nothing more and never shows up as a failed check. Rules
  // that ask who sent it (a source, a kind of sign-in) can't be answered yet and are looked at again below.
  const early = (allRules ?? []).filter((r) => r.stage === "drop" && !asksWho(r));
  if (early.length && inbox.status === "active") {
    try {
      const raw = await body();
      const { bytes: inner, contentType } = unwrapGithub({ bytes: raw, headers: keptHeaders(headers) }, claim === "website" ? "origin" : null);
      const { entries } = await parseEntries(inner, contentType).catch(() => ({ entries: [] as [string, unknown][] }));
      const drop = firstMatch(early, "drop", envelopeOf(entries, raw, { auth: null, source: null, trap: "" }));
      if (drop) return await dropped(drop, null);
    } catch (e) {
      if (e instanceof PayloadError) return withCors({ status: e.status, code: e.code, message: e.message });
      throw e;
    }
  }

  // 3) Verify the sender. This is the first of the checks: unless a source vouches for the request, it goes no further.
  let authVia: SubmissionMeta["authVia"];
  let identity: string; // what the per-source rate limit is keyed on
  if (claim === "website") {
    authVia = "origin";
    identity = `ip:${await hashVisitor(env, sender)}`; // a /64 for IPv6 (ratelimit.ts)
  } else if (claim === "signature") {
    // A signature header means "check the signature": a failure is final and never falls back to another credential.
    let raw: Uint8Array;
    try {
      raw = await body();
    } catch (e) {
      if (e instanceof PayloadError) return reply(c, { status: e.status, code: e.code, message: e.message });
      throw e;
    }
    let reason = "Signature mismatch.";
    // Several sources can sign the same way (two GitHub repositories, each with its own secret). Whichever secret fits is the sender.
    for (const s of signed) {
      const secret = await unseal(env, s._secret, s._secretContext);
      const result = secret ? await verifySignature(schemeOf(s.type), secret, headers, raw) : { ok: false as const, reason: "The signing secret on this inbox can't be read. Set it again." };
      if (result.ok) { sent = s; break; }
      reason = result.reason;
    }
    if (!sent) {
      // Its own bucket: forged requests must not be able to use up the allowance of the real sender.
      if (!(await withinEdgeLimit(env, `sigfail:${inbox.id}`))) return reply(c, tooMany);
      // The sender is told no, and the attempt is kept in Spam with the reason so a misconfigured webhook can be diagnosed from the
      // dashboard. What's kept is unverified, so it's capped (an attacker shouldn't be able to fill the database) and never emailed.
      const failures = await hit(env, `sigfail:${inbox.id}`, 3600, MAX_RECORDED_SIGNATURE_FAILURES_PER_HOUR);
      if (failures.count <= MAX_RECORDED_SIGNATURE_FAILURES_PER_HOUR && (await room("spam"))) {
        const claimed = signed.length === 1 ? signed[0] : null;
        await recordMessage(env, {
          inbox: asSource(inbox, claimed, "signature"), status: "filtered", error: { code: "invalid_signature", message: reason },
          // Anyone can make these up, so only a modest body is worth keeping; the reason matters more than the body.
          received: { bytes: raw.length <= MAX_BODY_BYTES ? raw : new Uint8Array(0), headers: keptHeaders(headers) },
          meta: { visitorHash, country, origin: c.req.header("Origin") ?? null, userAgent: c.req.header("User-Agent") ?? null, authVia: "signature", toR2: limits.r2, startedAt, sourceId: claimed?.id },
        });
      }
      return reply(c, { status: 401, code: "invalid_signature", message: reason });
    }
    // Signed requests share one rate-limit bucket per source (the provider's addresses vary).
    authVia = "signature";
    identity = `sig:${sent.id || inbox.id}`;
    origin = c.req.header("Origin") ?? null;
  } else {
    if (!key) {
      if (inbox.one && !sources.length) return reply(c, { status: 403, code: "no_sources", message: "This inbox doesn't take posts yet. Its owner needs to add a source under Connect." });
      // A signature on a request to an inbox that doesn't check signatures: say so, rather than asking for a header the sender may not be able to set.
      const unchecked = SIGNING_SCHEMES.some((s) => signatureHeaderPresent(s, headers));
      if (inbox.one && websites && !unchecked && !from) return reply(c, { status: 401, code: "missing_api_key", message: "Nothing says who this is from. A form has to be posted from a website this inbox allows; anything else needs a key or a signature." });
      const signs = sources.some((s) => schemeOf(s.type));
      const message = unchecked
        ? inbox.one ? "This request is signed, but no source on this inbox checks that kind of signature. Add one under Connect." : "This request is signed, but signed webhooks are off for this inbox. Turn them on under Connect."
        : signs ? "Sign the request, or send your API key as 'Authorization: Bearer <key>'" : "Send your API key as 'Authorization: Bearer <key>'";
      return reply(c, { status: 401, code: "missing_api_key", message });
    }
    const row = await env.DB.prepare("SELECT id, mapping_id, source_id, revoked_at, scope, last_used_at FROM api_keys WHERE key_hash = ?")
      .bind(await sha256Hex(key.key))
      .first<{ id: string; mapping_id: string; source_id: string | null; revoked_at: number | null; scope: string; last_used_at: number | null }>();
    if (!row || row.mapping_id !== inbox.id || row.revoked_at) {
      return reply(c, { status: 401, code: "invalid_api_key", message: "Invalid or revoked API key" });
    }
    // A read key can list messages but never add them, and each kind of key works in one place only: header keys never go in a URL.
    const wanted = key.via === "header" ? "send" : "hook";
    if (row.scope !== wanted) {
      return reply(c, { status: 403, code: "wrong_key_scope", message: row.scope === "read" ? "This is a read key. Use a send key to post messages." : key.via === "header" ? "This key is meant for a URL. Send a send key in the Authorization header." : "Only a URL key can be used in the address. Make one in the inbox's Connect tab, under Only a URL." });
    }
    sent = inbox.one ? sources.find((s) => s.id === row.source_id) : sources.find((s) => s.type === (key.via === "url" ? "url" : "key"));
    if (!sent) return reply(c, { status: 401, code: "invalid_api_key", message: "Invalid or revoked API key" });
    const seen = keySeen(env, row);
    if (seen) c.executionCtx.waitUntil(seen.run());
    authVia = key.via === "url" ? "url_key" : "api_key";
    identity = `key:${row.id}`;
    origin = c.req.header("Origin") ?? null;
  }
  if (!sent) return reply(c, { status: 401, code: "missing_api_key", message: "Nothing says who this is from." });
  const source = sent;
  const website = source.type === "website";
  /** Limits are counted per source, so a flood through a form can't shut out a webhook. */
  const bucket = source.id || inbox.id;
  /** The inbox as this source's messages see it (its name, and whether there is a spam trap). */
  const as = asSource(inbox, source, authVia);

  // (`mapping_paused` is the public error code from before inboxes were inboxes; sites may already check for it.)
  if (inbox.status === "paused" || !source.enabled) return withCors({ status: 403, code: "mapping_paused", message: "This form is paused." });

  // An account whose allowance is used up (as its plan read above shows) is turned away before anything is counted.
  const usage = account?.usage;
  const cutoff = usage?.messages_cutoff ?? usage?.messages_limit;
  if (env.TENANT && cutoff != null && usage!.messages_used + (usage!.messages_held ?? 0) >= cutoff) {
    markSpent(env, env.TENANT);
    return withCors(quotaExceeded);
  }

  // 4) Rate limits: at the edge first (only requests that got this far count), then the source's own setting.
  if (!(await withinEdgeLimit(env, `inbox:${bucket}`))) return withCors(tooMany);
  const rl = await hit(env, `rl:${bucket}:${identity}`, source.rate_limit_window, source.rate_limit_max);
  if (rl.count > source.rate_limit_max) {
    return withCors({ status: 429, code: "rate_limited", message: "Too many submissions, try again later", headers: { "Retry-After": String(rl.resetIn) } });
  }

  const meta: SubmissionMeta = {
    visitorHash,
    country,
    origin: origin ?? null,
    userAgent: c.req.header("User-Agent") ?? null,
    authVia,
    toR2: limits.r2,
    startedAt,
    sourceId: source.id || undefined,
  };

  // 5) Read the body. It is stored exactly as it arrived; parsing it here is only to look at it. Nothing is ever changed.
  let fields: Fields;
  let received: Received;
  let entries: [string, unknown][];
  try {
    received = { bytes: await body(), headers: keptHeaders(headers) };
    // The relay-loop counter only means something from a backend. A website visitor must not be able to set it.
    if (website) delete received.headers["x-postsink-hops"];
    const inner = unwrapGithub(received, authVia);
    // A verified payload is bounded by its total size only: one of GitHub's objects can be far longer than a form field.
    ({ entries } = await parseEntries(inner.bytes, inner.contentType));
    fields = toFields(entries, claim === "signature" ? limits.signedBytes : Math.max(HARD_VALUE_CAP, limits.r2 ? mostBytes : 0), MAX_FIELDS);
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
  if (as.honeypot_field) take(as.honeypot_field);

  let redirect: string | null = null;
  if (redirectRaw && website) {
    try {
      const u = new URL(redirectRaw);
      if (originAllowed(u.origin, source.allowed_origins)) redirect = u.toString();
    } catch {
      /* ignore bad redirect */
    }
  }
  const success = (data: Record<string, unknown>) => withCors({ status: created, data, redirect });

  // 6) Turnstile (websites with a secret configured), the rest of verifying the sender.
  if (website && source._turnstile) {
    // Stored sealed. One that can't be opened turns everyone away rather than letting the form go unchecked.
    const secret = await openTurnstile(env, source._turnstileContext, source._turnstile);
    if (!secret) return withCors({ status: 403, code: "captcha_failed", message: "Human verification isn't working on this form. Its owner needs to set the Turnstile secret again." });
    if (!(await verifyTurnstile(secret, turnstileToken, ip))) {
      return withCors({ status: 403, code: "captcha_failed", message: "Human verification failed" });
    }
  }

  // 7) The rules for this source, which see the request as it arrived: every header, and every field before any is taken out.
  const rules = (allRules ?? (await listRules(env, inbox.id, true))).filter((r) => appliesTo(r, source.id));
  const envelope = envelopeOf(entries, received.bytes, { auth: authVia, source: source.id || null, trap: as.honeypot_field });
  // Kept from here on, or turned away by a check: either way the source is one that works.
  const seen = sourceSeen(env, source);
  if (seen) c.executionCtx.waitUntil(seen.run());

  // Stage 1, drop, now that it is known who sent it: nothing is saved, counted or relayed. By default the sender can't tell it from success.
  const drop = firstMatch(rules, "drop", envelope);
  if (drop) return dropped(drop, redirect);

  // Stage 2, checks: is what the inbox asks for there? If not the sender is told why, and a copy is kept in Spam.
  const failed = firstMatch(rules, "check", envelope);
  const refusal = failed?.action.type === "reject"
    ? { code: checkCode(failed), message: failed.action.message }
    : fields.every(([, v]) => !v.trim()) ? { code: "empty_payload", message: "Submission is empty" } : null;
  if (refusal) {
    if (await room("spam")) await recordMessage(env, { inbox: as, status: "filtered", received, meta, error: refusal }, failed ? [failed] : []);
    return withCors({ status: 422, ...refusal });
  }

  // Stage 3, sort: which categories it belongs in (all that match), and whether it is spam or archived, which is saved but never relayed.
  const { sort, labels } = sorting(rules, envelope);
  const categories = labelsOf(labels);
  if (sort?.action.type === "spam") {
    // The spam trap is counted apart from the rest (Insights shows both).
    const why = sort.id === trapRuleId(inbox.id) && sort.conditions.every((x) => x.field === `body.${as.honeypot_field}` || x.field === "meta.auth")
      ? { status: "honeypot" as const, error: { code: "honeypot", message: "Honeypot field was filled" } }
      : { status: "filtered" as const, error: { code: "rule", message: `Matched the rule “${sort.name}”.` } };
    if (await room("spam")) await recordMessage(env, { inbox: as, received, meta, categories, ...why }, [sort, ...labels]);
    return success({ id: crypto.randomUUID() });
  }

  // 8) Daily cap keeps floods that slip past the other checks from filling the inbox (and the forwarding addresses).
  if (source.daily_limit > 0) {
    const day = await hit(env, `day:${bucket}`, 86400, source.daily_limit);
    if (day.count > source.daily_limit) {
      return withCors({ status: 429, code: "daily_limit", message: "Daily submission limit reached", headers: { "Retry-After": String(day.resetIn) } });
    }
  }

  if (website) {
    const today = await hit(env, `vday:${bucket}:${identity}`, 86400, VISITOR_DAILY);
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
  if (roomFor === "hold") return success({ id: await recordMessage(env, { inbox: as, status: "received", held: true, received, meta, categories }, labels) });

  if (sort) {
    const id = await recordMessage(env, { inbox: as, status: "received", archived: true, received, meta, categories }, [sort, ...labels]);
    return success({ id });
  }

  // 9) Store it, with its relays (stage 4 decides which, and can go by the categories it was just put in). That is what the sender is told about: once it's in the inbox,
  // the message is safe.
  const relayRules = allMatches(rules, "relay", envelopeOf(entries, received.bytes, { auth: authVia, source: source.id || null, trap: as.honeypot_field }, categories));
  const accepted = await acceptMessage(env, as, received, meta, new URL(c.req.url).origin, { relayRules, labelRules: labels, categories });

  // 10) Relaying happens after the response. A failure is recorded on the message (shown in the dashboard) and retried,
  // never turned into an error for the sender who already got through.
  c.executionCtx.waitUntil(accepted.relay());
  return success({ id: accepted.id });
};

for (const path of PATHS) {
  ingest.options(path, preflight);
  ingest.post(path, receive);
  ingest.all(path, (c) => reply(c, { status: 405, code: "method_not_allowed", message: "Use POST", headers: { Allow: "POST, OPTIONS" } }));
}

