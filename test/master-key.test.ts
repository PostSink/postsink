// MASTER_KEY: sessions signed and stored credentials sealed with a key that isn't in the database, without breaking what
// was stored before it was set.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../worker/app";
import { ensureSchema } from "../worker/schema";
import { b64url, getInstanceSecret, hmac } from "../worker/crypto";
import { openTurnstile, resealStored, seal, unseal } from "../worker/secret-box";
import type { Env } from "../worker/env";
import { sqliteD1 } from "./helpers/d1";
import { ORIGIN, client } from "./helpers/accounts";

const MASTER = "master-key-0123456789-abcdefghijklmnopqrstuvwxyz";
const NEXT = "another-master-key-9876543210-zyxwvutsrqponmlkj";

afterEach(() => vi.unstubAllGlobals());

async function db(extra: Partial<Env> = {}) {
  const { d1, raw } = sqliteD1();
  const env = { DB: d1, EMAIL: { send: vi.fn() }, ...extra } as unknown as Env;
  await ensureSchema(env);
  return { env, raw };
}

const value = (env: Env, key: string) => env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>().then((r) => r!.value);
const put = (env: Env, key: string, v: string) => env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 0)").bind(key, v).run();

describe("the secret box", () => {
  it("seals as before without a master key", async () => {
    const { env } = await db();
    const sealed = await seal(env, "token", "ctx");
    expect(sealed.startsWith("v2:")).toBe(true);
    expect(await unseal(env, sealed, "ctx")).toBe("token");
    expect(await unseal(env, sealed, "other")).toBeNull();
  });

  it("with a master key, still opens what was sealed before, and seals new values so a copy of the database can't open them", async () => {
    const { env } = await db();
    const old = await seal(env, "old-token", "ctx");
    env.MASTER_KEY = MASTER;
    expect(await unseal(env, old, "ctx")).toBe("old-token");
    const fresh = await seal(env, "new-token", "ctx");
    expect(fresh.startsWith("v3:")).toBe(true);
    expect(await unseal(env, fresh, "ctx")).toBe("new-token");
    // Someone with the database (and so the instance secret) but not the Worker's secrets:
    expect(await unseal({ ...env, MASTER_KEY: undefined }, fresh, "ctx")).toBeNull();
    expect(await unseal({ ...env, MASTER_KEY: NEXT }, fresh, "ctx")).toBeNull();
  });

  it("moves everything stored over to the master key, and leaves what it can't open alone", async () => {
    const { env } = await db();
    await put(env, "cf_api_token", await seal(env, "cf-token", "cf_api_token"));
    await put(env, "u:alice:resend_api_key", await seal(env, "re_alice", "u:alice:resend_api_key"));
    await put(env, "broken", "v2:not-really-sealed");
    await env.DB.prepare("INSERT INTO mappings (id, slug, name, mode, sender_email, sender_domain, receiver_email, verified_at, created_at, updated_at, signing_scheme, signing_secret, turnstile_secret) VALUES ('i1', 's1', 'n', 'browser', '', '', '', 0, 0, 0, 'github', ?, '0x4AAAplainsecret')")
      .bind(await seal(env, "whsec_x", "signing:i1")).run();
    env.MASTER_KEY = MASTER;
    expect(await resealStored(env)).toBe(false);
    expect((await value(env, "cf_api_token")).startsWith("v3:")).toBe(true);
    expect(await unseal(env, await value(env, "cf_api_token"), "cf_api_token")).toBe("cf-token");
    expect(await unseal(env, await value(env, "u:alice:resend_api_key"), "u:alice:resend_api_key")).toBe("re_alice");
    expect(await value(env, "broken")).toBe("v2:not-really-sealed");
    const row = (await env.DB.prepare("SELECT signing_secret, turnstile_secret FROM mappings WHERE id = 'i1'").first<{ signing_secret: string; turnstile_secret: string }>())!;
    expect(row.signing_secret.startsWith("v3:") && row.turnstile_secret.startsWith("v3:")).toBe(true);
    expect(await unseal(env, row.signing_secret, "signing:i1")).toBe("whsec_x");
    expect(await openTurnstile(env, "turnstile:i1", row.turnstile_secret)).toBe("0x4AAAplainsecret");
    // Nothing left to do: a second run changes nothing.
    const before = await value(env, "cf_api_token");
    await resealStored(env);
    expect(await value(env, "cf_api_token")).toBe(before);
  });

  it("works through more rows than one batch", async () => {
    const { env } = await db();
    for (let i = 0; i < 130; i++) await put(env, `k${String(i).padStart(3, "0")}`, await seal(env, `v${i}`, `k${String(i).padStart(3, "0")}`));
    env.MASTER_KEY = MASTER;
    while (await resealStored(env, 50));
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM settings WHERE value LIKE 'v2:%'").first<{ n: number }>();
    expect(left!.n).toBe(0);
  });

  it("rotates: with the old key as MASTER_KEY_PREVIOUS, values still open and move to the new one", async () => {
    const { env } = await db({ MASTER_KEY: MASTER });
    await put(env, "cf_api_token", await seal(env, "cf-token", "cf_api_token"));
    env.MASTER_KEY = NEXT;
    env.MASTER_KEY_PREVIOUS = MASTER;
    expect(await unseal(env, await value(env, "cf_api_token"), "cf_api_token")).toBe("cf-token");
    await resealStored(env);
    delete env.MASTER_KEY_PREVIOUS;
    expect(await unseal(env, await value(env, "cf_api_token"), "cf_api_token")).toBe("cf-token");
  });

  it("without a master key, still seals Turnstile secrets from before they were encrypted", async () => {
    const { env } = await db();
    await env.DB.prepare("INSERT INTO mappings (id, slug, name, mode, sender_email, sender_domain, receiver_email, verified_at, created_at, updated_at, turnstile_secret) VALUES ('i1', 's1', 'n', 'browser', '', '', '', 0, 0, 0, '0x4AAAplainsecret')").run();
    await resealStored(env);
    const stored = (await env.DB.prepare("SELECT turnstile_secret AS t FROM mappings").first<{ t: string }>())!.t;
    expect(stored.startsWith("v2:")).toBe(true);
    expect(await openTurnstile(env, "turnstile:i1", stored)).toBe("0x4AAAplainsecret");
  });
});

describe("dashboard sessions with a master key", () => {
  it("are signed with it, so the instance secret alone can't make one", async () => {
    const { env } = await db({ MASTER_KEY: MASTER });
    const { request } = client(createApp(), env);
    const post = (path: string, body: unknown) => request(`/api/admin${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const setup = await post("/setup", { password: "a-long-random-password" });
    const cookie = (setup.headers.get("set-cookie") ?? "").split(";")[0];
    const authed = async (c: string) => ((await (await request("/api/admin/session", { headers: { cookie: c, origin: ORIGIN } })).json()) as { authenticated: boolean }).authenticated;
    expect(await authed(cookie)).toBe(true);
    // A cookie made the way it was before, from what's in the database:
    const hash = await value(env, "admin_password_hash");
    const key = new Uint8Array(await hmac(await getInstanceSecret(env), "session-key:" + hash));
    const exp = String(Math.floor(Date.now() / 1000) + 3600);
    expect(await authed(`cmfr_session=${exp}.${b64url(await hmac(key, exp))}`)).toBe(false);
  });
});

describe("Turnstile secrets on inboxes", () => {
  it("are stored sealed, shown masked, and still check the visitor's token", async () => {
    const { env, raw } = await db();
    const { request, as } = client(createApp(), env);
    const setup = await request("/api/admin/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "a-long-random-password" }) });
    const api = as((setup.headers.get("set-cookie") ?? "").split(";")[0]);
    const made = await api("/inboxes", "POST", { name: "Form", mode: "browser", allowed_origins: ["https://site.example"], turnstile_secret: "0x4AAAAAAAsecretvalue" });
    expect(made.status, made.text).toBe(201);
    const stored = (raw.prepare("SELECT turnstile_secret AS t FROM mappings").get() as { t: string }).t;
    expect(stored.startsWith("v2:")).toBe(true);
    expect(made.text).not.toContain("0x4AAAAAAAsecretvalue");
    expect(made.body.inbox.turnstile_secret).toBe("••••••••");

    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const secret = new URLSearchParams(String(init.body)).get("secret")!;
      sent.push(secret);
      return Response.json({ success: secret === "0x4AAAAAAAsecretvalue" });
    }));
    const r = await request(`/v1/in/${made.body.inbox.slug}`, { method: "POST", headers: { origin: "https://site.example", "content-type": "application/json" }, body: JSON.stringify({ name: "Ada", "cf-turnstile-response": "token" }) });
    expect(r.status, await r.clone().text()).toBe(201);
    expect(sent).toEqual(["0x4AAAAAAAsecretvalue"]);

    // Saving the masked value back keeps the secret.
    expect((await api(`/inboxes/${made.body.inbox.id}`, "PATCH", { turnstile_secret: "••••••••" })).status).toBe(200);
    expect((raw.prepare("SELECT turnstile_secret AS t FROM mappings").get() as { t: string }).t).toBe(stored);
  });
});
