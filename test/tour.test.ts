// The guided tour: started by the first inbox, once, and remembered on the server so it isn't shown again elsewhere.

import { describe, expect, it } from "vitest";
import { admin } from "../worker/routes/admin";
import { migrate } from "../worker/schema";
import { getTour, saveTour, startTourOnce } from "../worker/tour";
import type { Env } from "../worker/env";
import { sqliteD1 } from "./helpers/d1";

async function setup() {
  const { d1 } = sqliteD1();
  await migrate(d1);
  const env = { DB: d1 } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const login = await admin.request("/setup", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify({ password: "a-long-test-password" }) }, env, ctx);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const dash = async (path: string, method = "GET", body?: unknown) => {
    const r = await admin.request(path, { method, headers: { cookie, origin: "http://localhost", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env, ctx);
    return { status: r.status, body: (await r.json()) as any };
  };
  return { d1, env, dash };
}

describe("tour", () => {
  it("is off until the first inbox is made, then on with nothing seen", async () => {
    const { dash } = await setup();
    expect((await dash("/tour")).body.tour).toEqual({ on: false, done: [] });
    expect((await dash("/inboxes", "POST", { name: "Hooks", mode: "server" })).status).toBe(201);
    expect((await dash("/tour")).body.tour).toEqual({ on: true, done: [] });
  });

  it("keeps what was seen, and a later inbox doesn't start it again", async () => {
    const { dash } = await setup();
    await dash("/inboxes", "POST", { name: "One", mode: "server" });
    expect((await dash("/tour", "PUT", { on: false, done: ["main", "rules"] })).status).toBe(200);
    await dash("/inboxes", "POST", { name: "Two", mode: "server" });
    expect((await dash("/tour")).body.tour).toEqual({ on: false, done: ["main", "rules"] });
  });

  it("an owner who already had inboxes before this version isn't shown it by itself", async () => {
    const { d1, dash } = await setup();
    await dash("/inboxes", "POST", { name: "One", mode: "server" });
    await d1.prepare("DELETE FROM settings WHERE key = 'tour'").run(); // as before there was a tour
    await dash("/inboxes", "POST", { name: "Two", mode: "server" });
    expect((await dash("/tour")).body.tour.on).toBe(false);
  });

  it("refuses what isn't a tour state, and leaves out guides it doesn't know", async () => {
    const { dash } = await setup();
    expect((await dash("/tour", "PUT", { on: "yes", done: [] })).status).toBe(400);
    expect((await dash("/tour", "PUT", { done: ["main"] })).status).toBe(400);
    expect((await dash("/tour", "PUT", { on: true, done: ["main", "<script>", "main"] })).body.tour).toEqual({ on: true, done: ["main"] });
  });

  it("is each account's own", async () => {
    const { env } = await setup();
    const as = (TENANT: string) => ({ ...env, TENANT }) as Env;
    await startTourOnce(as("alice"));
    await saveTour(as("alice"), { on: true, done: ["main"] });
    await startTourOnce(as("alice")); // already has one: left alone
    expect(await getTour(as("alice"))).toEqual({ on: true, done: ["main"] });
    expect(await getTour(as("bob"))).toEqual({ on: false, done: [] });
    expect(await getTour(env)).toEqual({ on: false, done: [] });
  });

  it("needs a signed-in owner", async () => {
    const { env } = await setup();
    const r = await admin.request("/tour", { headers: { origin: "http://localhost" } }, env, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
    expect(r.status).toBe(401);
  });
});
