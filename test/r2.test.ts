import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { admin } from "../worker/routes/admin";
import { ingest } from "../worker/routes/ingest";
import { readApi } from "../worker/routes/read";
import { migrate } from "../worker/schema";
import { sweepRelays } from "../worker/sweep";
import { retentionPurge } from "../worker/maintenance";
import { emptyTrash } from "../worker/bodies";
import type { Env } from "../worker/env";
import { sqliteD1 } from "./helpers/d1";
import { bigText, fakeR2 } from "./helpers/r2";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** A self-hosted instance with a bucket bound (unless `bound` is false). */
async function setup({ bound = true, on = true } = {}) {
  const hooks: string[] = [];
  let hookStatus = 200;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit = {}) => {
    hooks.push(new TextDecoder().decode(init.body as Uint8Array));
    return new Response("hook", { status: hookStatus });
  }));
  const r2 = fakeR2();
  const { d1, raw } = sqliteD1();
  await migrate(d1);
  const env = { DB: d1, ...(bound ? { BUCKET: r2.bucket } : {}) } as unknown as Env;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
  const app = new Hono<{ Bindings: Env }>().route("/api/admin", admin).route("/v1", ingest).route("/v1/inbox", readApi);
  const request = async (path: string, init: RequestInit = {}) => {
    const r = await app.request(`https://mail.example.com${path}`, init, env, ctx);
    await Promise.all(pending.splice(0));
    return r;
  };
  const login = await request("/api/admin/setup", { method: "POST", headers: { "content-type": "application/json", origin: "https://mail.example.com" }, body: JSON.stringify({ password: "a-long-test-password" }) });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const api = async <T = any>(path: string, method = "GET", body?: unknown) => {
    const r = await request(`/api/admin${path}`, { method, headers: { cookie, origin: "https://mail.example.com", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as T };
  };
  if (on && bound) expect((await api("/settings", "PUT", { use_r2: true })).status).toBe(200);
  const inbox = async (extra: Record<string, unknown> = {}) => {
    const r = await api("/inboxes", "POST", { name: "Hooks", mode: "server", filters: { maxFieldLength: 1024 * 1024, maxLinks: null }, ...extra });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.inbox.id as string, slug: r.body.inbox.slug as string, key: r.body.api_key as string };
  };
  const send = async (to: { slug: string; key: string }, body: string) => {
    const r = await request(`/v1/in/${to.slug}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${to.key}` }, body });
    return { status: r.status, body: (await r.json()) as { id: string; error?: { code: string } } };
  };
  const rowOf = (id: string) => raw.prepare("SELECT typeof(body) AS body, body_key, body_gz, body_size FROM messages WHERE id = ?").get(id) as { body: string; body_key: string | null; body_gz: number; body_size: number };
  return { env, raw, r2, api, inbox, send, request, rowOf, hooks, failHooks: () => (hookStatus = 503) };
}

const message = (kb: number) => JSON.stringify({ title: "Big report", message: bigText(kb) });

describe("without R2, or with it switched off", () => {
  it("takes 64 KB and no more, and can't be switched on without a bucket", async () => {
    const unbound = await setup({ bound: false });
    expect((await unbound.send(await unbound.inbox(), message(100))).status).toBe(413);
    expect((await unbound.api("/settings", "PUT", { use_r2: true })).body.error.code).toBe("no_bucket");
    expect((await unbound.api("/instance")).body.instance.storage).toEqual({ r2_available: false, r2_enabled: false, max_message_bytes: 65536, max_signed_bytes: 256 * 1024 });

    const off = await setup({ on: false });
    const inbox = await off.inbox();
    expect((await off.send(inbox, message(100))).status).toBe(413);
    expect((await off.send(inbox, message(12))).status).toBe(201); // (a field is capped at 20,000 characters)
    expect(off.r2.objects.size).toBe(0);
    expect((await off.api("/instance")).body.instance.storage).toMatchObject({ r2_available: true, r2_enabled: false });
  });
});

describe("with R2 switched on", () => {
  it("keeps a large message in the bucket only, and a small one in the database only", async () => {
    const w = await setup();
    const inbox = await w.inbox();
    const small = await w.send(inbox, message(4));
    const large = await w.send(inbox, message(300));
    expect(large.status).toBe(201);
    expect(w.rowOf(small.body.id)).toMatchObject({ body: "text", body_key: null });
    expect(w.rowOf(large.body.id)).toMatchObject({ body: "null", body_key: `messages/${inbox.id}/${large.body.id}`, body_gz: 1 });
    expect([...w.r2.objects.keys()]).toEqual([`messages/${inbox.id}/${large.body.id}`]);
  });

  it("shows, exports, reads and relays it whole", async () => {
    const w = await setup();
    const inbox = await w.inbox();
    await w.api(`/inboxes/${inbox.id}/destinations`, "POST", { type: "webhook", config: { url: "https://hooks.example.com/in" } });
    const sent = message(300);
    const { body } = await w.send(inbox, sent);
    expect(w.hooks).toEqual([sent]);
    const opened = (await w.api(`/messages/${body.id}`)).body.message;
    expect(opened.subject).toBe("[Hooks] Big report");
    expect(JSON.stringify(opened.payload)).toContain("the-very-end");
    expect((await w.api("/messages")).body.messages[0].subject).toBe("[Hooks] Big report");
    expect((await w.api("/export")).body.rows[0].payload).toContain("the-very-end");
    const key = (await w.api(`/inboxes/${inbox.id}/keys`, "POST", { scope: "read" })).body.api_key as string;
    const read = await w.request(`/v1/inbox/${inbox.slug}/messages/${body.id}`, { headers: { authorization: `Bearer ${key}` } });
    expect(await read.text()).toContain("the-very-end");
    await w.api(`/messages/${body.id}/replay`, "POST", {});
    expect(w.hooks[1]).toBe(sent);
  });

  it("hands out large messages a few to a page", async () => {
    const w = await setup();
    const inbox = await w.inbox();
    for (let i = 0; i < 3; i++) await w.send(inbox, message(300));
    const first = (await w.api("/messages")).body;
    expect(first.messages).toHaveLength(1);
    expect(first.next_before).toBeTruthy();
  });

  it("still takes only 64 KB from a website form", async () => {
    const w = await setup();
    const form = await w.inbox({ mode: "browser", allowed_origins: ["https://site.example"] });
    const post = (kb: number) => w.request(`/v1/in/${form.slug}`, { method: "POST", headers: { "content-type": "application/json", origin: "https://site.example" }, body: message(kb) });
    expect((await post(100)).status).toBe(413);
    expect((await post(12)).status).toBe(201);
  });

  it("removes the object however the message is deleted", async () => {
    const w = await setup();
    const inbox = await w.inbox();
    const other = await w.inbox();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await w.send(i === 3 ? other : inbox, message(40))).body.id);
    expect(w.r2.objects.size).toBe(4);

    await w.api(`/messages/${ids[0]}`, "DELETE");
    await w.api("/messages/bulk", "POST", { ids: [ids[1]], action: "delete" });
    expect(await emptyTrash(w.env)).toBe(2);
    expect(w.r2.objects.size).toBe(2);

    w.raw.prepare("UPDATE messages SET created_at = 1 WHERE id = ?").run(ids[2]);
    await retentionPurge(w.env);
    await w.api(`/inboxes/${other.id}`, "DELETE");
    await emptyTrash(w.env);
    expect(w.r2.objects.size).toBe(0);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM r2_trash").get()).toEqual({ n: 0 });
  });

  it("says so, and sends nothing, when the object is gone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await setup();
    const inbox = await w.inbox();
    await w.api(`/inboxes/${inbox.id}/destinations`, "POST", { type: "webhook", config: { url: "https://hooks.example.com/in" } });
    w.failHooks();
    const { body } = await w.send(inbox, message(40));
    w.r2.objects.clear();
    w.hooks.length = 0;

    const opened = (await w.api(`/messages/${body.id}`)).body.message;
    expect(opened.subject).toBe("Message body unavailable");
    expect((await w.api(`/messages/${body.id}/replay`, "POST", {})).body.error.code).toBe("body_unavailable");
    await sweepRelays(w.env, Date.now() + 3_600_000);
    expect(w.hooks).toEqual([]);
    expect(w.raw.prepare("SELECT state, next_attempt_at FROM relay_jobs").get()).toEqual({ state: "failed", next_attempt_at: null });
  });
});
