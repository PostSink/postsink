// Browser notifications: which browsers hear about what, read back the way a browser decrypts them, and the VAPID key.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../worker/app";
import { ensureSchema } from "../worker/schema";
import type { Env } from "../worker/env";
import type { Extension } from "../worker/extension";
import { b64url, b64urlDecode } from "../worker/crypto";
import { sqliteD1 } from "./helpers/d1";
import { client, inboxFor, internet } from "./helpers/accounts";
import { DEVICES, FORGET_AFTER_MS } from "../worker/push";
import { sweepRelays } from "../worker/sweep";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const enc = new TextEncoder();

/** A browser: its key pair and auth secret, and the subscription it would hand the dashboard. */
async function browser(endpoint: string) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const publicKey = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { endpoint, pair, publicKey, auth, subscription: { endpoint, keys: { p256dh: b64url(publicKey), auth: b64url(auth) } } };
}
type Browser = Awaited<ReturnType<typeof browser>>;

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/** What a browser does with a push it receives (RFC 8291, receiving side). */
async function decrypt(b: Browser, body: Uint8Array) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const theirs = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirs } as unknown as SubtleCryptoDeriveKeyAlgorithm, b.pair.privateKey, 256));
  const info = new Uint8Array([...enc.encode("WebPush: info\0"), ...b.publicKey, ...asPublic]);
  const ikm = await hkdf(b.auth, shared, info, 32);
  const cek = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, cek, body.slice(21 + idlen)));
  expect(plain[plain.length - 1]).toBe(2);
  return JSON.parse(new TextDecoder().decode(plain.slice(0, -1))) as { title: string; body: string; tag: string; url: string };
}

interface Pushed { endpoint: string; authorization: string; headers: Headers; body: Uint8Array }

async function deployment(extension?: Extension, vars: Partial<Env> = {}) {
  const net = internet();
  const pushed: Pushed[] = [];
  const gone = new Set<string>();
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const u = String(url);
    if (!u.startsWith("https://fcm.googleapis.com/") && !u.startsWith("https://web.push.apple.com/")) return inner(url, init);
    if (gone.has(u)) return new Response("", { status: 410 });
    const headers = new Headers(init.headers);
    pushed.push({ endpoint: u, authorization: headers.get("authorization") ?? "", headers, body: new Uint8Array(init.body as Uint8Array) });
    return new Response("", { status: 201 });
  }));
  const { d1, raw } = sqliteD1();
  const env = { DB: d1, EMAIL: { send: vi.fn() }, ...(extension ? { EXTENSION: extension } : {}), ...vars } as unknown as Env;
  await ensureSchema(env);
  const { request, as, send } = client(createApp(extension), env);
  const signedUp = await request("/api/admin/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "a-long-random-password" }) });
  const cookie = (signedUp.headers.get("set-cookie") ?? "").split(";")[0];
  const owner = { id: "owner", cookie, api: as(cookie) };
  const register = (b: Browser, choices: Record<string, unknown> = {}) => owner.api("/push", "PUT", { ...b.subscription, ...choices });
  const devices = () => (raw.prepare("SELECT endpoint FROM push_subscriptions ORDER BY endpoint").all() as { endpoint: string }[]).map((d) => d.endpoint);
  return { env, raw, net, pushed, gone, request, as, send, owner, register, devices };
}

async function withInbox(vars: Partial<Env> = {}) {
  const w = await deployment(undefined, vars);
  const inbox = await inboxFor(w.owner);
  return { ...w, inbox, post: (body: object) => w.send(inbox.slug, inbox.key, body) };
}

const LAPTOP = "https://fcm.googleapis.com/fcm/send/laptop-chrome";
const IPHONE = "https://web.push.apple.com/QGiphone";

describe("browser notifications", () => {
  it("reach a browser when a message arrives, encrypted for it and signed with the deployment's key", async () => {
    const w = await withInbox();
    const b = await browser(LAPTOP);
    const key = (await w.owner.api("/push")).body.key as string;
    expect(b64urlDecode(key)).toHaveLength(65);
    // The same key every time: browsers tie a subscription to it.
    expect((await w.owner.api("/push")).body.key).toBe(key);
    expect((await w.register(b)).status).toBe(200);

    const sent = (await (await w.post({ name: "Priya Nair", message: "40 chairs please" })).json()) as { id: string };
    expect(w.pushed).toHaveLength(1);
    const p = w.pushed[0];
    expect(p.endpoint).toBe(LAPTOP);
    expect(p.headers.get("content-encoding")).toBe("aes128gcm");
    expect(p.headers.get("urgency")).toBe("high");
    expect(await decrypt(b, p.body)).toEqual({ title: "Priya Nair", body: "[Hooks] New message from Priya Nair", tag: `message:${sent.id}`, url: `/mail?m=${sent.id}` });

    // VAPID: a JWT for that push service, signed by the key the browser subscribed with.
    const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(p.authorization)!;
    expect(k).toBe(key);
    const [head, claims, signature] = t.split(".");
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(claims)))).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "https://app.example.com" });
    const pub = await crypto.subtle.importKey("raw", b64urlDecode(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, b64urlDecode(signature), enc.encode(`${head}.${claims}`))).toBe(true);
  });

  it("use a VAPID key of one's own when the secrets are set", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pub = b64url(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer));
    const priv = ((await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey).d!;
    const w = await withInbox({ VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: "mailto:me@example.com" });
    expect((await w.owner.api("/push")).body.key).toBe(pub);
    await w.register(await browser(IPHONE));
    await w.post({ name: "a", message: "b" });
    expect(w.pushed[0].authorization.endsWith(`k=${pub}`)).toBe(true);
    const claims = w.pushed[0].authorization.split(" t=")[1].split(".")[1];
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(claims)))).toMatchObject({ aud: "https://web.push.apple.com", sub: "mailto:me@example.com" });
  });

  it("need a signed-in dashboard, and a real push service", async () => {
    const w = await withInbox();
    const b = await browser(LAPTOP);
    expect((await w.as("")("/push", "PUT", b.subscription)).status).toBe(401);
    expect((await w.owner.api("/push", "PUT", { ...b.subscription, endpoint: "https://evil.example/collect" })).status).toBe(400);
    expect((await w.owner.api("/push", "PUT", { ...b.subscription, keys: { p256dh: "AAAA", auth: "BBBB" } })).status).toBe(400);
    expect(w.devices()).toEqual([]);
  });

  it("follow what each browser chose", async () => {
    const w = await withInbox();
    const laptop = await browser(LAPTOP);
    const phone = await browser(IPHONE);
    await w.register(laptop, { previews: false });
    await w.register(phone, { new_messages: false });
    await w.post({ name: "Priya Nair", message: "hello" });
    expect(w.pushed.map((p) => p.endpoint)).toEqual([LAPTOP]);
    expect(await decrypt(laptop, w.pushed[0].body)).toMatchObject({ title: "PostSink", body: "New message" });

    w.pushed.length = 0;
    await w.register(laptop, { muted: [w.inbox.id] });
    await w.post({ name: "Priya Nair", message: "again" });
    expect(w.pushed).toEqual([]);
  });

  it("say when a relay fails for good, and open the failed message", async () => {
    const w = await withInbox();
    expect((await w.owner.api(`/inboxes/${w.inbox.id}/destinations`, "POST", { type: "webhook", name: "Orders", config: { url: "https://hooks.example/in" } })).status).toBeLessThan(300);
    const b = await browser(LAPTOP);
    await w.register(b, { new_messages: false });
    w.net.failHooks();
    await w.post({ name: "Priya", message: "hi" });
    await sweepRelays(w.env, Date.now() + 6 * 60_000);
    expect(w.pushed).toEqual([]);
    await sweepRelays(w.env, Date.now() + 40 * 60_000);
    expect(w.pushed).toHaveLength(1);
    const n = await decrypt(b, w.pushed[0].body);
    expect(n.title).toBe("Relay failed");
    expect(n.url).toMatch(/^\/mail\/failed\?m=/);
  });

  it("forget a browser its push service says is gone, and keep to the newest few", async () => {
    const w = await withInbox();
    await w.register(await browser(LAPTOP));
    w.gone.add(LAPTOP);
    await w.post({ name: "a", message: "b" });
    expect(w.devices()).toEqual([]);

    for (let i = 0; i < DEVICES + 2; i++) await w.register(await browser(`${LAPTOP}-${i}`));
    expect(w.devices()).toHaveLength(DEVICES);
  });

  it("send a test, forget a browser on sign-out, and stop after a month or signing out everywhere", async () => {
    const w = await withInbox();
    const b = await browser(LAPTOP);
    expect((await w.owner.api("/push/test", "POST", { endpoint: LAPTOP })).status).toBe(404);
    await w.register(b);
    expect((await w.owner.api("/push/test", "POST", { endpoint: LAPTOP })).status).toBe(200);
    expect((await decrypt(b, w.pushed[0].body)).tag).toBe("test");
    expect((await w.owner.api("/push/forget", "POST", { endpoint: LAPTOP })).status).toBe(200);
    expect(w.devices()).toEqual([]);

    w.pushed.length = 0;
    await w.register(b);
    w.raw.prepare("UPDATE push_subscriptions SET seen_at = ?").run(Date.now() - FORGET_AFTER_MS - 1000);
    await w.post({ name: "a", message: "b" });
    expect(w.pushed).toEqual([]);

    await w.register(b);
    expect((await w.owner.api("/sign-out-everywhere", "POST")).status).toBe(200);
    expect(w.devices()).toEqual([]);
  });

  it("send nothing until a browser turns them on", async () => {
    const w = await withInbox();
    await w.post({ name: "a", message: "b" });
    expect(w.pushed).toEqual([]);
  });
});
