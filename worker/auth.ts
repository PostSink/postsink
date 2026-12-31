import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Env } from "./env";
import { b64url, b64urlDecode, hmac, safeEqual, sha256Hex, signingSecret } from "./crypto";
import { getSetting, setSetting } from "./settings";
import { validateNewPassword, verifyPassword } from "./password";
import type { SessionInfo } from "../shared/types";
import { VERSION } from "./env";
import { accountEnv } from "./shards";
import { revokeAllAgentKeys } from "./agent-keys";

const COOKIE = "cmfr_session";
const SESSION_TTL_S = 60 * 60 * 24 * 7;
const PASSWORD_KEY = "admin_password_hash";
/** Changed to end every session at once ("Sign out everywhere"). */
const EPOCH_KEY = "session_epoch";

/** accounts: many people with their own accounts (an extension provides them). access: Cloudflare Access in front. password: there is a password to sign in with. setup: nobody has claimed the dashboard yet. */
export type AuthMode = "accounts" | "access" | "password" | "setup";

export function accessConfig(env: Env): { team: string; aud: string } | null {
  const team = (env.ACCESS_TEAM_DOMAIN ?? "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const aud = (env.ACCESS_AUD ?? "").trim();
  if (team && aud) return { team, aud };
  return null;
}

export interface AuthState {
  mode: AuthMode;
  /** The saved password's hash (password mode only); null while only the secret exists. */
  hash: string | null;
  /** The ADMIN_PASSWORD secret (password mode only), if it is usable. */
  secret?: string | null;
  /** Password mode: changes when someone signs out everywhere. */
  epoch?: string | null;
}

/**
 * The ADMIN_PASSWORD secret: a second password beside the saved one, which only whoever holds the Cloudflare account can
 * set or change, so they are never locked out. It is held to the same rules, since it works on the same public page.
 */
export function adminPassword(env: Env): { secret: string | null; status: "set" | "ignored" | null } {
  const value = (env.ADMIN_PASSWORD ?? "").trim();
  if (!value) return { secret: null, status: null };
  return validateNewPassword(value) ? { secret: null, status: "ignored" } : { secret: value, status: "set" };
}

export async function authState(env: Env): Promise<AuthState> {
  if (env.EXTENSION) return { mode: "accounts", hash: null };
  if (accessConfig(env)) return { mode: "access", hash: null };
  const [hash, epoch] = await Promise.all([getSetting(env, PASSWORD_KEY), getSetting(env, EPOCH_KEY)]);
  const { secret } = adminPassword(env);
  // With the secret set there is nothing to claim: a stranger can't choose the password of a new deployment.
  return hash || secret ? { mode: "password", hash, secret, epoch } : { mode: "setup", hash: null };
}

// ---- first-launch setup --------------------------------------------------------------------

/**
 * Atomically stores the first password. False when someone else got there first. Whoever sets it first owns the
 * dashboard, which is safe because an unclaimed instance has no Cloudflare token and nothing to act on.
 */
export async function claimPassword(env: Env, hash: string): Promise<boolean> {
  const res = await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING")
    .bind(PASSWORD_KEY, hash, Date.now())
    .run();
  return res.meta?.changes === 1;
}

export async function changePassword(env: Env, hash: string): Promise<void> {
  await setSetting(env, PASSWORD_KEY, hash);
  await revokeAllAgentKeys(env, "");
}

// ---- password sessions ---------------------------------------------------------------------

async function sessionKey(env: Env, state: AuthState): Promise<Uint8Array> {
  // Bound to both passwords, so changing, adding or removing either one invalidates every session, and to the epoch,
  // which "Sign out everywhere" changes. (No epoch is the same as before there was one, so nobody is signed out by an update.)
  const passwords = state.secret ? `${state.hash ?? ""}|${await sha256Hex(state.secret)}` : state.hash;
  const bound = state.epoch ? `${passwords}|epoch:${state.epoch}` : passwords;
  // With MASTER_KEY set, sessions are signed with it (crypto.ts): setting it signs everyone out once.
  return new Uint8Array(await hmac(await signingSecret(env), "session-key:" + bound));
}

async function sign(env: Env, state: AuthState, payload: string): Promise<string> {
  return b64url(await hmac(await sessionKey(env, state), payload));
}

export async function issueSession(c: Context<{ Bindings: Env }>): Promise<void> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_S;
  const payload = String(exp);
  // Read now, not passed in: the password may just have been saved.
  const sig = await sign(c.env, await authState(c.env), payload);
  setCookie(c, COOKIE, `${payload}.${sig}`, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Strict",
    path: "/",
    maxAge: SESSION_TTL_S,
  });
}

/** Ends every dashboard session on every device, and keeps this one signed in. Password mode only. */
export async function endAllSessions(c: Context<{ Bindings: Env }>): Promise<void> {
  await setSetting(c.env, EPOCH_KEY, crypto.randomUUID());
  // Browsers that were signed in were signed out with it: they register again when they sign in.
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ''").run();
  await revokeAllAgentKeys(c.env, "");
  await issueSession(c);
}

export function clearSession(c: Context<{ Bindings: Env }>): void {
  c.env.EXTENSION?.signOut(c);
  deleteCookie(c, COOKIE, { path: "/" });
}

async function hasValidSession(c: Context<{ Bindings: Env }>, state: AuthState): Promise<boolean> {
  const raw = getCookie(c, COOKIE);
  if (!raw) return false;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig) return false;
  const exp = Number(payload);
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  return safeEqual(sig, await sign(c.env, state, payload));
}

/** Either password will do. */
export async function checkPassword(state: AuthState, attempt: string): Promise<boolean> {
  const saved = state.hash ? await verifyPassword(attempt, state.hash) : false;
  const secret = state.secret ? await safeEqual(attempt, state.secret) : false;
  return saved || secret;
}

// ---- Cloudflare Access JWT -----------------------------------------------------------------

interface Jwk extends JsonWebKey {
  kid?: string;
}
let jwksCache: { team: string; keys: Jwk[]; at: number } | null = null;

async function getJwks(team: string, force = false): Promise<Jwk[]> {
  if (!force && jwksCache && jwksCache.team === team && Date.now() - jwksCache.at < 3600_000) return jwksCache.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Could not fetch Access certs (${res.status})`);
  const body = (await res.json()) as { keys?: Jwk[] };
  jwksCache = { team, keys: body.keys ?? [], at: Date.now() };
  return jwksCache.keys;
}

export async function verifyAccessJwt(env: Env, token: string): Promise<{ email?: string } | null> {
  const cfg = accessConfig(env);
  if (!cfg) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0]))) as { kid?: string; alg?: string };
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1]))) as {
      aud?: string | string[];
      iss?: string;
      exp?: number;
      nbf?: number;
      email?: string;
    };
    if (header.alg !== "RS256") return null;
    let keys = await getJwks(cfg.team);
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      keys = await getJwks(cfg.team, true);
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64urlDecode(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!ok) return null;
    const now = Date.now() / 1000;
    if (claims.exp && claims.exp < now) return null;
    if (claims.nbf && claims.nbf > now + 30) return null;
    if (claims.iss !== `https://${cfg.team}`) return null;
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!auds.includes(cfg.aud)) return null;
    return { email: claims.email };
  } catch {
    return null;
  }
}

// ---- unified entry points ------------------------------------------------------------------

export async function currentSession(c: Context<{ Bindings: Env }>): Promise<SessionInfo> {
  const state = await authState(c.env);
  if (state.mode === "accounts") {
    const who = await c.env.EXTENSION!.account(c);
    return { mode: "accounts", authenticated: !!who, email: who?.email, name: who?.name, extension: c.env.EXTENSION!.sessionInfo?.(c.env), version: VERSION };
  }
  if (state.mode === "setup") return { mode: "setup", authenticated: false, ...(adminPassword(c.env).status === "ignored" ? { admin_password_ignored: true } : {}), version: VERSION };
  if (state.mode === "access") {
    const token = c.req.header("Cf-Access-Jwt-Assertion") ?? getCookie(c, "CF_Authorization") ?? "";
    const id = token ? await verifyAccessJwt(c.env, token) : null;
    return { mode: "access", authenticated: !!id, email: id?.email, version: VERSION };
  }
  return { mode: "password", authenticated: await hasValidSession(c, state), version: VERSION };
}

/** Guards every /api/admin/* route except session, setup, login and logout. */
export const requireAdmin: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const account = c.env.EXTENSION ? await c.env.EXTENSION.account(c) : null;
  const session: Pick<SessionInfo, "authenticated" | "mode"> = c.env.EXTENSION ? { mode: "accounts", authenticated: !!account } : await currentSession(c);
  if (!session.authenticated) {
    return c.json({ ok: false, error: { code: session.mode === "setup" ? "setup_required" : "unauthenticated", message: "Authentication required" } }, 401);
  }
  // CSRF defence in depth on top of SameSite=Strict: state-changing requests must be same-origin.
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("Origin");
    if (origin && origin !== new URL(c.req.url).origin) {
      return c.json({ ok: false, error: { code: "bad_origin", message: "Cross-origin request blocked" } }, 403);
    }
  }
  // From here on the request is this account's: its data, its connections, none of the operator's.
  if (account) c.env = await accountEnv(c.env, account.id);
  await next();
};
