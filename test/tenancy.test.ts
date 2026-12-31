// Core's side of having several accounts: the isolation, and that an extension's answers are obeyed. The extension here
// is a stand-in: a cookie says who is signed in.

import { getCookie, deleteCookie } from "hono/cookie";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createWorker } from "../worker/app";
import { ensureSchema, migrate } from "../worker/schema";
import { sweepRelays } from "../worker/sweep";
import { maybeRunMaintenance, retentionPurge } from "../worker/maintenance";
import { bustResendCache } from "../worker/resend-api";
import type { Env } from "../worker/env";
import type { EmailRelay, Extension, Happened } from "../worker/extension";
import type { Submission } from "../worker/mail";
import { sqliteD1 } from "./helpers/d1";
import { bigText, fakeR2 } from "./helpers/r2";
import { OPERATOR, ORIGIN, client, expectNoReach, inboxFor, internet, twoAccounts, type Someone } from "./helpers/accounts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  bustResendCache();
});

function standIn() {
  const limits = { inboxes: 5, messageBytes: 64 * 1024, messages: 1000, retentionDays: 7 };
  const used = new Map<string, number>();
  /** Whom each account has verified, and what the relay was asked to send. */
  const verified = new Map<string, Set<string>>();
  /** Addresses each account has switched off for every inbox. */
  const off = new Map<string, Set<string>>();
  const relayed: { account: string; to: string[]; fromName: string }[] = [];
  /** What the relay was given for each, as the extension receives it. */
  const submissions: Submission[] = [];
  const email: EmailRelay = {
    // Checked again here, as an extension has to: a retry or a test send comes this way too.
    send: async (env, m) => {
      const blocked = await email.refuse(env, m.to);
      if (blocked.length) throw Object.assign(new Error(`${blocked.join(", ")} isn't verified`), { code: "E_RECIPIENT_NOT_VERIFIED" });
      relayed.push({ account: env.TENANT!, to: m.to, fromName: m.fromName });
      submissions.push(m.submission);
      return { messageId: "relay-1" };
    },
    refuse: async (env, to) => to.filter((a) => !verified.get(env.TENANT!)?.has(a)),
    off: async (env, to) => to.filter((a) => off.get(env.TENANT!)?.has(a)),
    choices: async (env) => [...(verified.get(env.TENANT!) ?? [])].map((e) => ({ email: e, usable: true, note: "verified" })),
  };
  let refusal: string | null = null;
  const purge = vi.fn(async () => {});
  const extension: Extension = {
    account: async (c) => {
      const id = getCookie(c, "who");
      return id ? { id, email: `${id}@example.com`, name: id } : null;
    },
    signOut: (c) => void deleteCookie(c, "who"),
    sessionInfo: () => ({ hello: "there" }),
    limits: async (_env, id) => ({ inboxes: limits.inboxes, messageBytes: limits.messageBytes, usage: { name: "test", inboxes_limit: limits.inboxes, messages_limit: limits.messages, messages_used: Math.min(used.get(id) ?? 0, limits.messages), retention_limit_days: limits.retentionDays } }),
    allowance: async (_env, id) => {
      used.set(id, (used.get(id) ?? 0) + 1);
      return used.get(id)! <= limits.messages;
    },
    purge,
    email,
    refusal: async (_env, _id, feature) => (feature === "email" ? refusal : null),
    retriesPerRun: 30,
  };
  return { extension, limits, verified, off, relayed, submissions, purge, used, setRefusal: (why: string | null) => void (refusal = why) };
}

async function accounts(extra: Partial<Env> = {}) {
  const net = internet();
  const { d1, raw } = sqliteD1();
  await migrate(d1);
  const ext = standIn();
  const operatorEmail = vi.fn(async () => ({ messageId: "operator" }));
  const env = {
    DB: d1, EXTENSION: ext.extension, EMAIL: { send: operatorEmail },
    RESEND_API_KEY: OPERATOR.resend,
    ...extra,
  } as unknown as Env;
  const app = createApp(ext.extension);
  const { request, as, send } = client(app, env);
  const user = (id: string): Someone => ({ id, cookie: `who=${id}`, api: as(`who=${id}`) });
  return { ...ext, env, app, raw, net, request, as, send, user, operatorEmail };
}

const two = async () => {
  const w = await accounts();
  return twoAccounts(w, w.user("alice-id"), w.user("bob-id"));
};

describe("an account that can only be looked at", () => {
  it("is read and nothing else: no change by its owner, no message by a sender, no read mark by a script", async () => {
    const w = await accounts();
    const alice = w.user("alice"), bob = w.user("bob");
    const [hers, his] = [await inboxFor(alice), await inboxFor(bob)];
    const readKey = (await alice.api(`/inboxes/${hers.id}/keys`, "POST", { name: "script", scope: "read" })).body.api_key as string;
    const { id } = (await (await w.send(hers.slug, hers.key, { message: "hi" })).json()) as { id: string };
    w.extension.readOnly = async (_env, account) => (account === "alice" ? "Only to look at." : null);

    expect((await w.send(hers.slug, hers.key, { message: "hi" })).status).toBe(410);
    const refused = await alice.api(`/inboxes/${hers.id}`, "PATCH", { name: "x" });
    expect([refused.status, refused.body.error]).toMatchObject([403, { code: "read_only", message: "Only to look at." }]);
    expect((await alice.api(`/messages/${id}`, "DELETE")).status).toBe(403);
    expect((await alice.api(`/messages/${id}`)).status).toBe(200);
    expect((await alice.api("/instance")).body.instance.read_only).toBe("Only to look at.");
    const byScript = (method: string, body?: unknown) => w.request(`/v1/inbox/${hers.slug}/messages/${id}`, { method, headers: { authorization: `Bearer ${readKey}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    expect((await byScript("GET")).status).toBe(200);
    expect((await byScript("PATCH", { read: true })).status).toBe(403);
    w.extension.off = async (_env, account) => account === "alice";
    expect((await byScript("GET")).status).toBe(404);
    expect((await alice.api("/logout", "POST")).status).toBe(200);

    // Everyone else is as they were.
    expect((await w.send(his.slug, his.key, { message: "hi" })).status).toBe(201);
    expect((await bob.api(`/inboxes/${his.id}`, "PATCH", { name: "x" })).status).toBe(200);
    expect((await bob.api("/instance")).body.instance.read_only).toBeUndefined();
  });
});

describe("without an extension", () => {
  it("there is one owner, whatever the environment says", async () => {
    const { d1 } = sqliteD1();
    const env = { DB: d1, APP_MODE: "cloud" } as unknown as Env;
    await ensureSchema(env);
    const r = await createWorker().fetch(new Request("https://app.example.com/api/admin/session"), env, {} as ExecutionContext);
    expect(await r.json()).toMatchObject({ mode: "setup", authenticated: false });
  });
});

describe("signed out", () => {
  it("sees the extension's session facts, and nothing else opens", async () => {
    const w = await accounts();
    const anon = w.as("");
    expect((await anon("/session")).body).toMatchObject({ mode: "accounts", authenticated: false, extension: { hello: "there" } });
    expect((await anon("/setup", "POST", { password: "a-long-test-password" })).status).toBe(409);
    expect((await anon("/login", "POST", { password: "x" })).status).toBe(400);
    // Records whose ids look like the open routes are not open.
    for (const path of ["/inboxes", "/messages/setup", "/messages/session", "/messages/recover", "/inboxes/login", "/inboxes/recover", "/instance", "/export"]) expect((await anon(path)).status, path).toBe(401);
    expect((await anon("/email/addresses/logout", "DELETE")).status).toBe(401);
    expect(w.net.calls).toHaveLength(0);
  });
});

describe("one account can't reach another's anything", () => {
  it("on every dashboard route there is", async () => {
    await expectNoReach(await two());
  });

  it("while each still sees their own", async () => {
    const { w, alice, bob, message } = await two();
    expect((await alice.api("/messages")).text).toContain("AliceMarkerMessage");
    expect((await alice.api(`/messages/${message}`)).status).toBe(200);
    expect((await alice.api("/export")).body.total).toBe(2);
    const mine = await bob.api("/messages?folder=all");
    expect(mine.body.messages).toHaveLength(1);
    expect(mine.text).toContain("bobs own");
    expect((await bob.api("/inboxes")).body.inboxes.map((i: { name: string }) => i.name)).toEqual(["Bob"]);
    expect((await bob.api("/analytics")).body.analytics.totals.total).toBe(1);
    // Alice's failing relay is hers alone.
    w.raw.prepare("UPDATE messages SET forward_status = 'failed' WHERE id = ?").run(message);
    expect((await alice.api("/messages?folder=failed")).body.messages).toHaveLength(1);
    expect((await bob.api("/messages?folder=failed")).body.messages).toHaveLength(0);
  });

  it("nor have a source's icon fetched", async () => {
    const { w, alice, bob, one } = await two();
    const made = await alice.api(`/inboxes/${one}/sources`, "POST", { type: "website", name: "Shop", allowed_origins: ["https://shop.alice.example"] });
    const before = w.net.calls.length;
    expect((await bob.api(`/sources/${made.body.source.id}/icon`)).status).toBe(404);
    expect(w.net.calls).toHaveLength(before);
  });

  it("through the read API either: a key opens its own inbox only", async () => {
    const { w, bob, inbox, bobInbox, message } = await two();
    const key = (await bob.api(`/inboxes/${bobInbox.id}/keys`, "POST", { scope: "read" })).body.api_key as string;
    const read = (path: string) => w.request(`/v1/inbox/${path}`, { headers: { authorization: `Bearer ${key}` } });
    expect((await read(`${inbox.slug}/messages`)).status).toBe(401);
    expect((await read(`${bobInbox.slug}/messages/${message}`)).status).toBe(404);
  });
});

describe("email goes out only through the extension's relay", () => {
  const relay = (to = ["me@example.com"]) => ({ forward_enabled: true, forward_to: to });
  type W = Awaited<ReturnType<typeof accounts>>;
  const verify = (w: W, id: string, ...emails: string[]) => w.verified.set(id, new Set(emails));
  const sentThrough = (w: W) => w.net.calls.filter((c) => /cloudflare|resend/.test(c.url));

  it("sends with no sender of the inbox's own, through the relay, never the Worker's binding or a provider", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    verify(w, "alice-id", "me@example.com");
    const inbox = await inboxFor(alice, relay());
    await w.send(inbox.slug, inbox.key, { name: "Ada", message: "hi" });
    expect(w.relayed).toEqual([{ account: "alice-id", to: ["me@example.com"], fromName: "Hooks" }]);
    expect(w.operatorEmail).not.toHaveBeenCalled();
    expect(sentThrough(w)).toHaveLength(0);
    expect(w.raw.prepare("SELECT state FROM relay_jobs").get()).toEqual({ state: "sent" });
  });

  it("refuses an address that isn't verified when the inbox is saved, and says which", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    verify(w, "alice-id", "me@example.com");
    const inbox = await inboxFor(alice);
    const r = await alice.api(`/inboxes/${inbox.id}`, "PATCH", relay(["me@example.com", "stranger@example.com"]));
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ error: { code: "recipient_unverified" }, missing: ["stranger@example.com"] });
    // Another account's verified address is no use to this one.
    verify(w, "bob-id", "stranger@example.com");
    expect((await alice.api(`/inboxes/${inbox.id}`, "PATCH", relay(["stranger@example.com"]))).body.error.code).toBe("recipient_unverified");
    expect((await alice.api(`/inboxes/${inbox.id}`, "PATCH", relay())).status).toBe(200);
  });

  it("hands the relay the raw message, not an email of it: its fields, inbox, subject, where it came from, and where to open it", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    verify(w, "alice-id", "me@example.com");
    const inbox = await inboxFor(alice, relay());
    const sent = (await (await w.send(inbox.slug, inbox.key, { name: "Ada", email: "ada@visitor.example", message: "hi\nthere" })).json()) as { id: string };
    expect(w.submissions).toHaveLength(1);
    expect(w.submissions[0]).toMatchObject({
      inbox: { id: inbox.id, name: "Hooks" }, subject: expect.stringContaining("Hooks"), isTest: false, recordId: sent.id,
      url: expect.stringMatching(new RegExp(`/mail/inbox/${inbox.id}\\?m=${sent.id}$`)),
    });
    expect(w.submissions[0].fields).toEqual(expect.arrayContaining([["name", "Ada"], ["email", "ada@visitor.example"], ["message", "hi\nthere"]]));
    // The test button hands over a test, which isn't a stored message.
    expect((await alice.api(`/inboxes/${inbox.id}/addresses/test`, "POST", { address: "me@example.com" })).status).toBe(200);
    expect(w.submissions[1]).toMatchObject({ isTest: true, url: null, recordId: "test", fields: [["message", "If you can read this, this relay works."]] });
  });

  it("an address the account switched off is skipped, not failed: no job, no error, and on again it is sent to", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    verify(w, "alice-id", "me@example.com", "you@example.com");
    const inbox = await inboxFor(alice, relay(["me@example.com", "you@example.com"]));
    w.off.set("alice-id", new Set(["me@example.com"]));
    await w.send(inbox.slug, inbox.key, { message: "one" });
    expect(w.relayed.map((r) => r.to)).toEqual([["you@example.com"]]);
    expect(w.raw.prepare("SELECT state, error_code FROM relay_jobs").all()).toEqual([{ state: "sent", error_code: null }]);
    // Every address off: nothing is planned at all, so there is nothing to fail, retry or tell the owner about.
    w.off.set("alice-id", new Set(["me@example.com", "you@example.com"]));
    await w.send(inbox.slug, inbox.key, { message: "two" });
    expect(w.relayed).toHaveLength(1);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM relay_jobs").get()).toEqual({ n: 1 });
    w.off.delete("alice-id");
    await w.send(inbox.slug, inbox.key, { message: "three" });
    expect(w.relayed.map((r) => r.to)).toEqual([["you@example.com"], ["me@example.com", "you@example.com"]]);
  });

  it("an address un-verified after the message was queued is not sent to, by a retry or by hand", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await accounts();
    const alice = w.user("alice-id");
    verify(w, "alice-id", "me@example.com");
    const inbox = await inboxFor(alice, relay());
    const sent = (await (await w.send(inbox.slug, inbox.key, { message: "hi" })).json()) as { id: string };
    expect(w.relayed).toHaveLength(1);
    verify(w, "alice-id"); // removed since
    w.raw.prepare("UPDATE relay_jobs SET state = 'failed', attempts = 2, next_attempt_at = 1").run();
    expect(await sweepRelays(w.env)).toBe(1);
    const again = await alice.api(`/messages/${sent.id}/forward`, "POST");
    expect(again.status).toBe(502);
    expect(w.relayed).toHaveLength(1);
    expect(w.raw.prepare("SELECT state, error_code FROM relay_jobs").get()).toEqual({ state: "failed", error_code: "E_RECIPIENT_NOT_VERIFIED" });
  });

  it("a retry from the cron runs as the message's owner", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await accounts();
    const alice = w.user("alice-id");
    verify(w, "alice-id", "me@example.com");
    const inbox = await inboxFor(alice, relay());
    await w.send(inbox.slug, inbox.key, { message: "hi" });
    w.raw.prepare("UPDATE relay_jobs SET state = 'failed', attempts = 2, next_attempt_at = 1").run();
    expect(await sweepRelays(w.env)).toBe(1);
    expect(w.relayed.map((r) => r.account)).toEqual(["alice-id", "alice-id"]);
  });

  it("an inbox's test send goes through the relay too, and without a sender", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    verify(w, "alice-id", "me@example.com");
    const inbox = await inboxFor(alice, relay());
    expect((await alice.api(`/inboxes/${inbox.id}/addresses/test`, "POST", { address: "me@example.com" })).status).toBe(200);
    expect(w.relayed).toHaveLength(1);
  });

  it("a plan that leaves email out can't turn it on", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    verify(w, "alice-id", "me@example.com");
    w.setRefusal("Email is part of the Pro plan.");
    const inbox = await inboxFor(alice);
    expect((await alice.api(`/inboxes/${inbox.id}`, "PATCH", relay())).body.error).toMatchObject({ code: "email_not_included", message: "Email is part of the Pro plan." });
    expect((await alice.api("/instance")).body.instance).toMatchObject({ email: { managed: true }, refused: { email: "Email is part of the Pro plan." } });
  });

  describe("a new website form's default email copies", () => {
    // As the dashboard sends it: email copies off and no addresses.
    const form = { name: "Contact", mode: "browser", kind: "form", allowed_origins: ["https://site.example"], forward_enabled: false, forward_to: [] };
    const made = async (who: Someone, body: Record<string, unknown> = form) => {
      const r = await who.api("/inboxes", "POST", body);
      expect(r.status, r.text).toBe(201);
      return r.body.inbox as { id: string; slug: string; forward_enabled: boolean; forward_to: string[] };
    };

    it("go to the address the extension offers, and the first submission is emailed there", async () => {
      const w = await accounts();
      const alice = w.user("alice-id");
      verify(w, "alice-id", "alice-id@example.com");
      w.extension.defaultEmail = async (_env, id) => `${id}@example.com`;
      const inbox = await made(alice);
      expect(inbox).toMatchObject({ forward_enabled: true, forward_to: ["alice-id@example.com"] });
      const r = await w.request(`/v1/send/${inbox.slug}`, { method: "POST", headers: { origin: "https://site.example", "content-type": "application/json" }, body: JSON.stringify({ email: "ada@example.com", message: "hello" }) });
      expect(r.status, await r.clone().text()).toBeLessThan(300);
      expect(w.relayed).toEqual([{ account: "alice-id", to: ["alice-id@example.com"], fromName: "Contact" }]);
    });

    it("are left out where they couldn't be sent, and the inbox is still made", async () => {
      const w = await accounts();
      const alice = w.user("alice-id");
      w.extension.defaultEmail = async (_env, id) => `${id}@example.com`;
      // Not an address the relay will send to.
      expect(await made(alice)).toMatchObject({ forward_enabled: false, forward_to: [] });
      // A plan without email.
      verify(w, "alice-id", "alice-id@example.com");
      w.setRefusal("Email is part of the Pro plan.");
      expect(await made(alice)).toMatchObject({ forward_enabled: false, forward_to: [] });
    });

    it("only for a form made with none, and never without the hook", async () => {
      const w = await accounts();
      const alice = w.user("alice-id");
      verify(w, "alice-id", "alice-id@example.com", "other@example.com");
      expect(await made(alice)).toMatchObject({ forward_enabled: false, forward_to: [] });
      w.extension.defaultEmail = async (_env, id) => `${id}@example.com`;
      expect(await made(alice, { ...form, forward_enabled: true, forward_to: ["other@example.com"] })).toMatchObject({ forward_to: ["other@example.com"] });
      expect(await made(alice, { ...form, forward_to: ["other@example.com"] })).toMatchObject({ forward_enabled: false, forward_to: ["other@example.com"] });
      expect((await inboxFor(alice, { kind: "webhook" }))).toBeTruthy();
      expect(w.raw.prepare("SELECT forward_enabled FROM mappings WHERE kind = 'webhook'").get()).toEqual({ forward_enabled: 0 });
    });
  });

  it("without a relay an account sends nothing, even though the operator has keys", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await accounts();
    delete w.extension.email;
    const alice = w.user("alice-id");
    const inbox = await inboxFor(alice);
    // Even if a relay is somehow on (it was set up before the relay went away).
    w.raw.prepare("UPDATE mappings SET forward_enabled = 1, forward_to = '[\"me@example.com\"]', sender_email = 'a@example.com'").run();
    await w.send(inbox.slug, inbox.key, { message: "hi" });
    expect(w.operatorEmail).not.toHaveBeenCalled();
    expect(sentThrough(w)).toHaveLength(0);
    expect(w.raw.prepare("SELECT state, error_code FROM relay_jobs").get()).toEqual({ state: "failed", error_code: "E_EMAIL_UNAVAILABLE" });
  });

  it("an account has no providers or domains of its own to set up", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    for (const [path, method] of [["/email/domains", "GET"], ["/email/domains", "POST"], ["/email/addresses", "GET"], ["/email/test", "POST"], ["/resend/key", "PUT"], ["/resend/domains", "GET"]] as const) {
      expect((await alice.api(path, method, method === "GET" ? undefined : { key: "re_" + "k".repeat(30), domain: "example.com" })).status, path).toBe(404);
    }
    verify(w, "alice-id", "me@example.com");
    expect((await alice.api("/email/choices")).body).toEqual({ ok: true, managed: true, choices: [{ email: "me@example.com", usable: true, note: "verified" }] });
    expect((await w.user("bob-id").api("/email/choices")).body.choices).toEqual([]);
  });
});

describe("the extension's limits are kept", () => {
  it("on inboxes, messages and retention", async () => {
    const w = await accounts();
    Object.assign(w.limits, { inboxes: 1, messages: 1 });
    const alice = w.user("alice-id");
    const inbox = await inboxFor(alice);
    expect((await alice.api("/inboxes", "POST", { name: "one more", mode: "server" })).body.error.code).toBe("plan_limit");
    expect((await w.send(inbox.slug, inbox.key, { message: "fine" })).status).toBe(201);
    const over = await w.send(inbox.slug, inbox.key, { message: "one too many" });
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: { code: string } }).error.code).toBe("quota_exceeded");
    expect((await alice.api("/settings", "PUT", { default_retention_days: 30 })).status).toBe(400);
    expect((await alice.api("/instance")).body.instance).toMatchObject({ auth_mode: "accounts", inboxes: 0, usage: { name: "test" }, default_retention_days: 7 });
  });

  it("shows the plan's retention as the default until the account saves its own, as the extension's purge keeps it", async () => {
    const w = await accounts();
    w.limits.retentionDays = 120; // longer than core's own 90-day default
    const alice = w.user("alice-id");
    const days = async () => (await alice.api("/instance")).body.instance.default_retention_days;
    expect(await days()).toBe(120);
    expect((await alice.api("/settings", "PUT", { default_retention_days: 45 })).status).toBe(200);
    expect(await days()).toBe(45);
    w.limits.retentionDays = 30; // a smaller plan caps what was saved
    expect(await days()).toBe(30);
  });

  it("keeps a message the extension holds out of every folder, export and count, and relays nothing", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    w.verified.set("alice-id", new Set(["me@example.com"]));
    const notified = vi.fn(async () => {});
    w.extension.notify = notified;
    const inbox = await inboxFor(alice, { forward_enabled: true, forward_to: ["me@example.com"] });
    expect((await alice.api(`/inboxes/${inbox.id}/destinations`, "POST", { type: "webhook", config: { url: "https://hooks.example.com/in" } })).status).toBe(201);
    w.extension.allowance = async (_env, _id, kind) => (kind === "message" ? "hold" : true);
    const r = await w.send(inbox.slug, inbox.key, { message: "kept for later" });
    expect(r.status).toBe(201);
    const { id } = (await r.json()) as { id: string };
    expect(w.raw.prepare("SELECT status, error_code FROM messages WHERE id = ?").get(id)).toEqual({ status: "filtered", error_code: "held" });
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM relay_jobs").get()).toEqual({ n: 0 });
    expect(w.relayed).toEqual([]);
    expect(notified).not.toHaveBeenCalled();
    for (const folder of ["inbox", "spam", "all", "archived", "starred", "trash"]) {
      expect((await alice.api(`/messages?folder=${folder}`)).body.messages, folder).toEqual([]);
    }
    for (const folder of ["inbox", "spam", "all"]) expect((await alice.api(`/export?folder=${folder}&format=json`)).text, folder).not.toContain("kept for later");
    expect((await alice.api("/inboxes?totals=1")).body.inboxes[0].stats).toMatchObject({ total: 0, unread: 0, spam: 0 });
    expect((await alice.api("/analytics?days=7")).body.analytics?.totals ?? (await alice.api("/analytics?days=7")).body.totals).toMatchObject({ total: 0 });
    // Nor can it be read, changed or deleted by its id, which its sender was given.
    expect((await alice.api(`/messages/${id}`)).status).toBe(404);
    expect((await alice.api(`/messages/${id}`, "PATCH", { status: "received" })).status).toBe(404);
    await alice.api(`/messages/${id}`, "DELETE");
    await alice.api("/messages/bulk", "POST", { ids: [id], action: "not_spam" });
    expect(w.raw.prepare("SELECT status, error_code FROM messages WHERE id = ?").get(id)).toEqual({ status: "filtered", error_code: "held" });
    // Released by the service, it is an ordinary message.
    w.raw.prepare("UPDATE messages SET status = 'received', error_code = NULL, error_message = NULL WHERE id = ?").run(id);
    expect((await alice.api("/messages?folder=inbox")).body.messages.map((m: { id: string }) => m.id)).toEqual([id]);
  });

  it("past the allowance, up to the margin the extension keeps, and hands it the request's waitUntil", async () => {
    const w = await accounts();
    const used = () => w.used.get("alice-id") ?? 0;
    const later: unknown[] = [];
    // The extension keeps one more than the allowance of 2, and says so.
    w.extension.limits = async () => ({ inboxes: 5, messageBytes: 64 * 1024, usage: { name: "test", inboxes_limit: 5, messages_limit: 2, messages_cutoff: 3, messages_used: used(), retention_limit_days: 7 } });
    w.extension.allowance = async (_env, id, _kind, after) => {
      after?.(Promise.resolve("told"));
      later.push(after);
      w.used.set(id, used() + 1);
      return used() <= 3;
    };
    const alice = w.user("alice-id");
    const inbox = await inboxFor(alice);
    for (const n of [1, 2, 3]) expect((await w.send(inbox.slug, inbox.key, { n })).status).toBe(201);
    expect((await w.send(inbox.slug, inbox.key, { n: 4 })).status).toBe(429);
    expect(later.every((f) => typeof f === "function")).toBe(true);
  });

  it("turns a used-up account's senders away before counting anything, and stops asking D1 for a while", async () => {
    const w = await accounts();
    Object.assign(w.limits, { messages: 2 });
    const alice = w.user("alice-id");
    const inbox = await inboxFor(alice);
    const form = (await alice.api("/inboxes", "POST", { name: "Site", mode: "browser", allowed_origins: [ORIGIN] })).body.inbox;
    expect((await w.send(inbox.slug, inbox.key, { n: 1 })).status).toBe(201);
    expect((await w.send(inbox.slug, inbox.key, { n: 2 })).status).toBe(201);
    const counters = () => (w.raw.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(count), 0) AS hits FROM rate_counters").get() as { n: number; hits: number });
    const before = counters();
    // The plan shows the month used up, so this is turned away before any counter moves.
    const over = await w.send(inbox.slug, inbox.key, { n: 3 });
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: { code: string } }).error.code).toBe("quota_exceeded");
    expect(counters()).toEqual(before);
    // After that, this isolate doesn't ask the plan, or D1, again for a while, whichever inbox is posted to.
    const limits = vi.spyOn(w.extension, "limits");
    const prepare = vi.spyOn(w.env.DB, "prepare");
    const post = (n: number) => w.request(`/v1/in/${form.slug}`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", "CF-Connecting-IP": "198.51.100.9" }, body: JSON.stringify({ n }) });
    for (let i = 0; i < 5; i++) expect((await w.send(inbox.slug, inbox.key, { n: 4 + i })).status).toBe(429);
    for (let i = 0; i < 5; i++) expect((await post(i)).status).toBe(429);
    expect(limits).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalled();
    expect(prepare.mock.calls.map(([sql]) => sql).filter((sql) => !/FROM mappings WHERE slug|FROM api_keys WHERE key_hash|last_maintenance|schema_version/.test(sql))).toEqual([]);
    expect(counters()).toEqual(before);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 2 });
  });

  it("stops writing a counter once it is over its limit", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    const inbox = await inboxFor(alice, { rate_limit_max: 3, rate_limit_window: 60 });
    const codes: number[] = [];
    for (let i = 0; i < 10; i++) codes.push((await w.send(inbox.slug, inbox.key, { n: i })).status);
    expect(codes).toEqual([201, 201, 201, ...Array(7).fill(429)]);
    // One past the limit is the most it ever reads: the rest were turned away without a write.
    expect(w.raw.prepare("SELECT count FROM rate_counters WHERE key LIKE 'rl:%'").all()).toEqual([{ count: 4 }]);
  });

  it("asks D1 about a made-up address once, and records a key's use at most every quarter of an hour", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    const inbox = await inboxFor(alice);
    const prepare = vi.spyOn(w.env.DB, "prepare");
    const lookups = () => prepare.mock.calls.filter(([sql]) => sql.includes("FROM mappings WHERE slug")).length;
    expect((await w.send("no-such-inbox", "x", {})).status).toBe(404);
    expect((await w.send("no-such-inbox", "x", {})).status).toBe(404);
    expect(lookups()).toBe(1);
    const seen = () => prepare.mock.calls.filter(([sql]) => sql.startsWith("UPDATE api_keys SET last_used_at")).length;
    for (let i = 0; i < 3; i++) expect((await w.send(inbox.slug, inbox.key, { n: i })).status).toBe(201);
    expect(seen()).toBe(1);
  });

  it("keeps strangers posting to a website form from using up the month", async () => {
    const w = await accounts();
    Object.assign(w.limits, { messages: 300 }); // a tenth of it, 30, is the most the account's forms take in a day
    const alice = w.user("alice-id");
    const form = (await alice.api("/inboxes", "POST", { name: "Site", mode: "browser", allowed_origins: [ORIGIN], rate_limit_max: 1000, daily_limit: 0 })).body.inbox;
    const post = (ip: string) => w.request(`/v1/in/${form.slug}`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", "CF-Connecting-IP": ip }, body: JSON.stringify({ message: "hi" }) });
    const codes = async (ip: string, n: number) => {
      const out: (string | number)[] = [];
      for (let i = 0; i < n; i++) {
        const r = await post(ip);
        out.push(r.status === 201 ? 201 : ((await r.json()) as { error: { code: string } }).error.code);
      }
      return out;
    };
    // One visitor: 20 a day.
    expect(await codes("198.51.100.1", 21)).toEqual([...Array(20).fill(201), "visitor_daily_limit"]);
    // Many visitors: the account's forms stop at 30 for the day, well short of the month's 300.
    expect(await codes("198.51.100.2", 11)).toEqual([...Array(10).fill(201), "daily_limit"]);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 30 });
    // Its server inboxes, which need a key, aren't held back by the forms.
    const hooks = await inboxFor(alice);
    expect((await w.send(hooks.slug, hooks.key, { message: "from my backend" })).status).toBe(201);
  });

  it("leaves the clean-up to the extension", async () => {
    const w = await accounts();
    w.raw.prepare("INSERT INTO mappings (id, slug, name, mode, sender_email, sender_domain, receiver_email, verified_at, created_at, updated_at) VALUES ('old', 'old', 'Old', 'server', '', '', '', 0, 1, 1)").run();
    w.raw.prepare("INSERT INTO messages (id, mapping_id, status, payload, created_at) VALUES ('m', 'old', 'received', '[]', 1)").run();
    await retentionPurge(w.env);
    expect(w.purge).toHaveBeenCalledOnce();
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 1 });
  });

  it("on size: large messages go to R2, and are their owner's only", async () => {
    const r2 = fakeR2();
    const w = await accounts({ BUCKET: r2.bucket });
    const alice = w.user("alice-id");
    const bob = w.user("bob-id");
    const inbox = await inboxFor(alice, { filters: { maxFieldLength: 1024 * 1024 } });
    const report = { message: bigText(100) };
    expect((await w.send(inbox.slug, inbox.key, report)).status).toBe(413);
    expect((await alice.api("/instance")).body.instance.storage).toEqual({ r2_available: false, r2_enabled: false, max_message_bytes: 65536, max_signed_bytes: 256 * 1024 });
    expect((await alice.api("/settings", "PUT", { use_r2: true })).status).toBe(400); // not a switch with accounts

    w.limits.messageBytes = 1024 * 1024;
    const sent = await w.send(inbox.slug, inbox.key, report);
    expect(sent.status).toBe(201);
    const { id } = (await sent.json()) as { id: string };
    expect([...r2.objects.keys()]).toEqual([`messages/${inbox.id}/${id}`]);
    expect((await alice.api(`/messages/${id}`)).text).toContain("the-very-end");
    expect((await bob.api(`/messages/${id}`)).status).toBe(404);
    expect((await bob.api("/export")).text).not.toContain("the-very-end");
    expect((await bob.api(`/messages/${id}/replay`, "POST", {})).status).toBe(404);
  });
});

describe("what an extension's plans leave out, and where it puts bodies", () => {
  it("refuses to set up or use a feature, and still honours what was set up before", async () => {
    const w = await accounts();
    const alice = w.user("alice-id");
    const inbox = await inboxFor(alice);
    const hook = (await alice.api(`/inboxes/${inbox.id}/destinations`, "POST", { type: "webhook", config: { url: "https://hooks.example.com/in" } })).body.destination.id as string;
    const { id } = (await (await w.send(inbox.slug, inbox.key, { note: "hi" })).json()) as { id: string };

    w.extension.refusal = async (_env, _account, feature) => (feature === "relay:discord" ? null : `No ${feature}`);
    w.net.calls.length = 0;
    const refused = [
      await alice.api("/export"),
      await alice.api(`/inboxes/${inbox.id}/signing`, "PUT", { scheme: "github" }),
      await alice.api(`/inboxes/${inbox.id}/destinations`, "POST", { type: "webhook", config: { url: "https://hooks.example.com/two" } }),
      await alice.api(`/messages/${id}/replay`, "POST", {}),
      await alice.api(`/messages/${id}/replay`, "POST", { target_id: hook }),
    ];
    expect(refused.map((r) => [r.status, r.body.error.code])).toEqual(refused.map(() => [403, "plan_limit"]));
    // The dashboard is told, so it doesn't offer Retry or Send again on a webhook only to have it refused.
    expect((await alice.api("/instance")).body.instance.refused).toMatchObject({ replay: "No replay", signing: "No signing" });
    expect(w.net.calls).toEqual([]);
    expect((await alice.api(`/inboxes/${inbox.id}/destinations`, "POST", { type: "discord", config: { url: "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_-ABCDEFG" } })).status).toBe(201);
    await w.send(inbox.slug, inbox.key, { note: "still relayed" });
    expect(w.net.calls.some((c) => c.url === "https://hooks.example.com/in")).toBe(true);
  });

  it("keeps bodies from the rule's size in the bucket, and lists them from a preview", async () => {
    const r2 = fakeR2();
    const get = vi.spyOn(r2.bucket, "get");
    const w = await accounts({ BUCKET: r2.bucket });
    w.limits.messageBytes = 100 * 1024;
    w.extension.bucket = { from: 4096, key: (account, inboxId, messageId) => `tenants/${account}/${inboxId}/${messageId}` };
    const alice = w.user("alice-id");
    const inbox = await inboxFor(alice, { filters: { maxFieldLength: 100 * 1024 } });
    const post = async (body: unknown) => ((await (await w.send(inbox.slug, inbox.key, body)).json()) as { id: string }).id;
    /** A request of exactly `bytes`. */
    const sized = (bytes: number) => ({ title: "Sized", message: "x".repeat(bytes - JSON.stringify({ title: "Sized", message: "" }).length) });

    const small = await post(sized(4095));
    expect(r2.objects.size).toBe(0);
    const large = await post(sized(4096));
    expect([...r2.objects.keys()]).toEqual([`tenants/alice-id/${inbox.id}/${large}`]);
    for (let i = 0; i < 12; i++) await post(sized(5000));

    get.mockClear();
    const listed = (await alice.api("/messages?limit=100")).body;
    expect(listed.messages).toHaveLength(14); // not cut short for bodies it never fetched
    expect(listed.messages.every((m: { subject: string }) => m.subject === "[Hooks] Sized")).toBe(true);
    expect(get).not.toHaveBeenCalled();
    expect((await alice.api("/messages?search=sized")).body.messages.length).toBeGreaterThan(0);

    const whole = (await alice.api(`/messages/${large}`)).body.message;
    expect(whole.payload.find(([k]: [string, string]) => k === "message")[1]).toHaveLength(sized(4096).message.length);
    expect(get).toHaveBeenCalledOnce();
    expect((await alice.api(`/messages/${small}`)).status).toBe(200);
  });

  it("holds website forms to the plan's size", async () => {
    const w = await accounts({ BUCKET: fakeR2().bucket });
    w.limits.messageBytes = 100 * 1024;
    const form = await w.user("alice-id").api("/inboxes", "POST", { name: "Form", mode: "browser", allowed_origins: ["https://site.example"], filters: { maxFieldLength: 100 * 1024 } });
    const post = (kb: number) => w.request(`/v1/in/${form.body.inbox.slug}`, { method: "POST", headers: { "content-type": "application/json", origin: "https://site.example" }, body: JSON.stringify({ message: bigText(kb) }) });
    expect((await post(80)).status).toBe(201);
    expect((await post(110)).status).toBe(413);
  });

  it("comes back soon for a clean-up it didn't finish", async () => {
    const w = await accounts();
    const slot = () => w.raw.prepare("SELECT value FROM settings WHERE key = 'last_maintenance'").get();
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(3_000_000_000_000); // later than any real run in this file, which would otherwise throttle this one
    w.extension.purge = async () => true;
    await maybeRunMaintenance(w.env);
    expect(slot()).toBeUndefined();
    clock.mockReturnValue(3_000_000_700_000);
    w.extension.purge = async () => false;
    await maybeRunMaintenance(w.env);
    expect(slot()).toBeDefined();
  });
});

describe("an extension's own pieces", () => {
  it("routes under the dashboard API are behind sign-in, and run as the account", async () => {
    const { extension } = standIn();
    extension.routes = (app) => app.get("/api/admin/mine", (c) => c.json({ tenant: c.env.TENANT, operator: c.env.RESEND_API_KEY ?? null }));
    const { d1 } = sqliteD1();
    await migrate(d1);
    const { as } = client(createApp(extension), { DB: d1, EXTENSION: extension, RESEND_API_KEY: OPERATOR.resend } as unknown as Env);
    expect((await as("")("/mine")).status).toBe(401);
    expect((await as("who=alice-id")("/mine")).body).toEqual({ tenant: "alice-id", operator: null });
  });

  it("tables are created after core's, with a version of their own", async () => {
    const { extension } = standIn();
    extension.migrations = [{ version: 1, run: async (db) => void (await db.prepare("CREATE TABLE theirs (inbox TEXT REFERENCES mappings(id))").run()) }];
    const { d1, raw } = sqliteD1();
    await ensureSchema({ DB: d1, EXTENSION: extension } as unknown as Env);
    expect(raw.prepare("SELECT key, value FROM settings WHERE key LIKE '%schema_version' ORDER BY key").all()).toEqual([
      { key: "extension_schema_version", value: "1" },
      { key: "schema_version", value: "27" },
    ]);
  });
});

describe("telling an extension what happened", () => {
  async function listening() {
    const w = await accounts();
    const heard: (Happened & { account?: string })[] = [];
    w.extension.notify = async (env, happened) => void heard.push({ ...happened, account: env.TENANT });
    const alice = w.user("alice-id");
    const inbox = await inboxFor(alice);
    return { ...w, heard, alice, inbox };
  }
  const hook = (alice: Someone, id: string) => alice.api(`/inboxes/${id}/destinations`, "POST", { type: "webhook", config: { url: "https://hooks.example.com/in" } });

  it("says once, to the owner, that a message arrived", async () => {
    const w = await listening();
    const sent = (await (await w.send(w.inbox.slug, w.inbox.key, { title: "Disk full" })).json()) as { id: string };
    expect(w.heard).toEqual([expect.objectContaining({ kind: "message", account: "alice-id", inbox: { id: w.inbox.id, name: "Hooks" }, messageId: sent.id, fields: [["title", "Disk full"]] })]);
  });

  it("says that a relay failed only when nothing will try it again", async () => {
    const w = await listening();
    await hook(w.alice, w.inbox.id);
    w.net.failHooks();
    await w.send(w.inbox.slug, w.inbox.key, { a: 1 });
    const failed = () => w.heard.filter((h) => h.kind === "relay_failed");
    expect(failed()).toEqual([]);
    await sweepRelays(w.env, Date.now() + 6 * 60_000);
    expect(failed()).toEqual([]);
    await sweepRelays(w.env, Date.now() + 40 * 60_000);
    expect(failed()).toEqual([expect.objectContaining({ account: "alice-id" })]);
  });

  it("takes the message and relays it when telling fails", async () => {
    const w = await listening();
    w.extension.notify = async () => { throw new Error("no"); };
    vi.spyOn(console, "error").mockImplementation(() => {});
    await hook(w.alice, w.inbox.id);
    expect((await w.send(w.inbox.slug, w.inbox.key, { a: 1 })).status).toBe(201);
    expect(w.net.calls.filter((c) => c.url.startsWith("https://hooks.example.com"))).toHaveLength(1);
  });
});
