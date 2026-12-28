import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ingest } from "../worker/routes/ingest";
import { migrate } from "../worker/schema";
import { sha256Hex } from "../worker/crypto";
import { seal } from "../worker/secret-box";
import { generateSigningSecret, validSecret, verifySignature } from "../worker/signing";
import { publicInbox, getInboxById } from "../worker/inboxes";
import type { Env } from "../worker/env";
import { unpackBody } from "../worker/stored";
import { sqliteD1 } from "./helpers/d1";

const ctx = { waitUntil: (p: Promise<unknown>) => void p.catch(() => {}), passThroughOnException() {} } as unknown as ExecutionContext;
const enc = new TextEncoder();

// The GitHub docs' own test vector, so this isn't checked only against our own code.
const GH_SECRET = "It's a Secret to Everybody";
const GH_BODY = "Hello, World!";
const GH_SIG = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

const ghHeaders = (sig: string) => new Headers({ "x-hub-signature-256": sig });
const gh = (secret: string, body: string | Buffer) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

/** Shopify HMAC-SHA256, Base64-encoded, computed independently with node:crypto. */
const shopify = (secret: string, body: string | Buffer) => createHmac("sha256", secret).update(body).digest("base64");
const STD_SECRET = "whsec_" + Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
/** Standard Webhooks, computed with node:crypto from the spec's formula rather than with the code under test. */
function std(secret: string, id: string, ts: number, body: string | Buffer) {
  const key = Buffer.from(secret.slice(6), "base64");
  const sig = createHmac("sha256", key).update(Buffer.concat([Buffer.from(`${id}.${ts}.`), Buffer.from(body)])).digest("base64");
  return new Headers({ "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": `v1,${sig}` });
}
const nowSec = () => Math.floor(Date.now() / 1000);

describe("GitHub-style signatures", () => {
  it("accepts the documented test vector", async () => {
    expect((await verifySignature("github", GH_SECRET, ghHeaders(GH_SIG), enc.encode(GH_BODY))).ok).toBe(true);
  });
  it("rejects a tampered body, the wrong secret and malformed headers", async () => {
    expect((await verifySignature("github", GH_SECRET, ghHeaders(GH_SIG), enc.encode("Hello, World?"))).ok).toBe(false);
    expect((await verifySignature("github", "another secret", ghHeaders(GH_SIG), enc.encode(GH_BODY))).ok).toBe(false);
    for (const bad of ["", "sha256=", "sha256=zz", GH_SIG.replace("sha256=", "sha1="), GH_SIG.slice(0, -2), GH_SIG.toUpperCase().replace("SHA256=", "md5=")]) {
      expect((await verifySignature("github", GH_SECRET, ghHeaders(bad), enc.encode(GH_BODY))).ok).toBe(false);
    }
  });
  it("is computed over the raw bytes, not a re-serialised body", async () => {
    const raw = '{ "name" :  "Zoë 日本語" ,\n  "emoji":"🎉" }'; // odd whitespace + non-ASCII: JSON.stringify(JSON.parse(raw)) would differ
    const bytes = Buffer.from(raw);
    expect((await verifySignature("github", GH_SECRET, ghHeaders(gh(GH_SECRET, bytes)), bytes)).ok).toBe(true);
    const reserialised = enc.encode(JSON.stringify(JSON.parse(raw)));
    expect((await verifySignature("github", GH_SECRET, ghHeaders(gh(GH_SECRET, bytes)), reserialised)).ok).toBe(false);
  });
});

describe("Shopify signatures", () => {
  const secret = "shopify-app-client-secret";
  const body = '{"id":123,"topic":"orders/create"}';

  it("accepts Base64 HMAC-SHA256 of the raw body", async () => {
    const headers = new Headers({ "x-shopify-hmac-sha256": shopify(secret, body) });
    expect((await verifySignature("shopify", secret, headers, enc.encode(body))).ok).toBe(true);
  });

  it("rejects tampered bodies, wrong secrets, missing and malformed signatures", async () => {
    const headers = new Headers({ "x-shopify-hmac-sha256": shopify(secret, body) });
    expect((await verifySignature("shopify", secret, headers, enc.encode(body + " "))).ok).toBe(false);
    expect((await verifySignature("shopify", "wrong-secret", headers, enc.encode(body))).ok).toBe(false);
    expect((await verifySignature("shopify", secret, new Headers(), enc.encode(body))).ok).toBe(false);
    for (const bad of ["", "abc", "A".repeat(44), "A".repeat(43) + "!", shopify(secret, body).slice(0, -1)]) {
      expect((await verifySignature("shopify", secret, new Headers({ "x-shopify-hmac-sha256": bad }), enc.encode(body))).ok).toBe(false);
    }
  });

  it("verifies the exact raw request bytes", async () => {
    const raw = Buffer.from("{ \"name\" : \"Zoë 日本語\", \"n\": 1 }");
    const headers = new Headers({ "x-shopify-hmac-sha256": shopify(secret, raw) });
    expect((await verifySignature("shopify", secret, headers, raw)).ok).toBe(true);
    const reserialized = enc.encode(JSON.stringify(JSON.parse(raw.toString())));
    expect((await verifySignature("shopify", secret, headers, reserialized)).ok).toBe(false);
  });
});

describe("Standard Webhooks signatures", () => {
  const body = '{"type":"invoice.paid",  "n": 1}';
  it("accepts a valid signature and rejects tampering, wrong secret, stale or future timestamps", async () => {
    const t = nowSec();
    expect((await verifySignature("standard", STD_SECRET, std(STD_SECRET, "msg_1", t, body), enc.encode(body))).ok).toBe(true);
    expect((await verifySignature("standard", STD_SECRET, std(STD_SECRET, "msg_1", t, body), enc.encode(body + " "))).ok).toBe(false);
    const other = "whsec_" + Buffer.from("fedcba9876543210fedcba9876543210").toString("base64");
    expect((await verifySignature("standard", STD_SECRET, std(other, "msg_1", t, body), enc.encode(body))).ok).toBe(false);
    expect((await verifySignature("standard", STD_SECRET, std(STD_SECRET, "msg_1", t - 301, body), enc.encode(body))).ok).toBe(false);
    expect((await verifySignature("standard", STD_SECRET, std(STD_SECRET, "msg_1", t + 301, body), enc.encode(body))).ok).toBe(false);
    expect((await verifySignature("standard", STD_SECRET, std(STD_SECRET, "msg_1", t - 299, body), enc.encode(body))).ok).toBe(true);
  });
  it("the id and timestamp are part of what's signed", async () => {
    const t = nowSec();
    const h = std(STD_SECRET, "msg_1", t, body);
    h.set("webhook-id", "msg_2");
    expect((await verifySignature("standard", STD_SECRET, h, enc.encode(body))).ok).toBe(false);
    const h2 = std(STD_SECRET, "msg_1", t, body);
    h2.set("webhook-timestamp", String(t + 1));
    expect((await verifySignature("standard", STD_SECRET, h2, enc.encode(body))).ok).toBe(false);
  });
  it("accepts any one of several listed signatures and ignores unknown versions", async () => {
    const t = nowSec();
    const good = std(STD_SECRET, "msg_1", t, body).get("webhook-signature")!;
    const h = std(STD_SECRET, "msg_1", t, body);
    h.set("webhook-signature", `v1,AAAA v2,${good.slice(3)} ${good}`);
    expect((await verifySignature("standard", STD_SECRET, h, enc.encode(body))).ok).toBe(true);
    h.set("webhook-signature", `v2,${good.slice(3)}`);
    expect((await verifySignature("standard", STD_SECRET, h, enc.encode(body))).ok).toBe(false);
  });
  it("validates and generates secrets", () => {
    expect(validSecret("standard", STD_SECRET)).toBe(true);
    expect(validSecret("standard", "not-a-secret")).toBe(false);
    expect(validSecret("standard", "whsec_!!!")).toBe(false);
    expect(validSecret("github", "")).toBe(false);
    expect(validSecret("standard", generateSigningSecret("standard"))).toBe(true);
    expect(generateSigningSecret("github")).toMatch(/^[0-9a-f]{64}$/);
  });
});

async function setup(scheme: "github" | "standard" | "shopify", secret: string) {
  const { d1, raw } = sqliteD1();
  await migrate(d1);
  const env = { DB: d1 } as unknown as Env;
  raw.prepare(`INSERT INTO mappings (id, slug, name, mode, kind, sender_email, sender_domain, receiver_email, verified_at, created_at, updated_at) VALUES ('I', 'slug', 'Hooks', 'server', 'webhook', '', '', '', 0, 1, 1)`).run();
  raw.prepare("UPDATE mappings SET signing_scheme = ?, signing_secret = ? WHERE id = 'I'").run(scheme, await seal(env, secret, "signing:I"));
  const key = async (id: string, secretKey: string, scope: string) =>
    raw.prepare("INSERT INTO api_keys (id, mapping_id, name, scope, prefix, key_hash, created_at) VALUES (?, 'I', 'k', ?, 'cmfr_', ?, 1)").run(id, scope, await sha256Hex(secretKey));
  await key("k-send", "send-key", "send"); await key("k-hook", "hook-key", "hook"); await key("k-read", "read-key", "read");
  const post = (body: string | Buffer, headers: Record<string, string>, query = "") =>
    ingest.request(`/send/slug${query}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body }, env, ctx);
  const count = () => (raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE status = 'received'").get() as { n: number }).n;
  const failed = () => raw.prepare("SELECT status, error_code, error_message, subject, auth_via, body FROM messages WHERE status <> 'received'").all() as { status: string; error_code: string; error_message: string; subject: string; auth_via: string; body: string }[];
  return { env, raw, post, count, failed };
}
const code = async (r: Response) => ((await r.json()) as { error?: { code: string } }).error?.code;

describe("signed webhooks into an inbox", () => {
  it("GitHub-style: valid signature stores the message and records how it arrived", async () => {
    const { post, count, raw } = await setup("github", GH_SECRET);
    const body = JSON.stringify({ title: "Push to main", repository: "postsink" });
    const res = await post(body, { "x-hub-signature-256": gh(GH_SECRET, body) });
    expect(res.status).toBe(200);
    expect(count()).toBe(1);
    expect((raw.prepare("SELECT auth_via FROM messages").get() as { auth_via: string }).auth_via).toBe("signature");
  });

  it("Shopify: valid signature stores the message and records how it arrived", async () => {
    const { post, count, raw } = await setup("shopify", "shopify-secret");
    const body = JSON.stringify({ id: 123, email: "buyer@example.com" });
    const res = await post(body, { "x-shopify-hmac-sha256": shopify("shopify-secret", body), "x-shopify-topic": "orders/create" });
    expect(res.status).toBe(200);
    expect(count()).toBe(1);
    expect((raw.prepare("SELECT auth_via FROM messages").get() as { auth_via: string }).auth_via).toBe("signature");
  });

  it("Shopify: invalid signature stores nothing", async () => {
    const { post, count } = await setup("shopify", "shopify-secret");
    const body = JSON.stringify({ id: 123 });
    const res = await post(body, { "x-shopify-hmac-sha256": shopify("wrong-secret", body), "x-shopify-topic": "orders/create" });
    expect(res.status).toBe(401);
    expect(await code(res)).toBe("invalid_signature");
    expect(count()).toBe(0);
  });

  it("a bad signature is final: it doesn't fall back to a valid API key, and stores nothing", async () => {
    const { post, count } = await setup("github", GH_SECRET);
    const body = JSON.stringify({ title: "x" });
    const r = await post(body, { "x-hub-signature-256": gh("wrong", body), authorization: "Bearer send-key" });
    expect(r.status).toBe(401);
    expect(await code(r)).toBe("invalid_signature");
    const t = await post(body + " ", { "x-hub-signature-256": gh(GH_SECRET, body) });
    expect(t.status).toBe(401);
    expect(count()).toBe(0);
  });

  it("without a signature header, a Bearer key still works and nothing at all is refused", async () => {
    const { post, count } = await setup("github", GH_SECRET);
    expect((await post('{"title":"x"}', { authorization: "Bearer send-key" })).status).toBe(200);
    const none = await post('{"title":"x"}', {});
    expect(none.status).toBe(401);
    expect(await code(none)).toBe("missing_api_key");
    expect(count()).toBe(1);
  });

  it("the scheme is the inbox's, not the request's: a header for the other scheme is just not a credential", async () => {
    const { post, count } = await setup("standard", STD_SECRET);
    const body = JSON.stringify({ title: "x" });
    const r = await post(body, { "x-hub-signature-256": gh(STD_SECRET, body) });
    expect(r.status).toBe(401);
    expect(await code(r)).toBe("missing_api_key");
    expect(count()).toBe(0);
    const h = std(STD_SECRET, "msg_9", nowSec(), body);
    expect((await post(body, Object.fromEntries(h.entries()))).status).toBe(200);
  });

  it("Standard Webhooks: a stale timestamp is refused", async () => {
    const { post } = await setup("standard", STD_SECRET);
    const body = '{"title":"x"}';
    const r = await post(body, Object.fromEntries(std(STD_SECRET, "msg_1", nowSec() - 3600, body).entries()));
    expect(r.status).toBe(401);
    expect(await code(r)).toBe("invalid_signature");
  });

  it("a signed body can be bigger than a plain one (GitHub payloads often are), and a huge one is refused", async () => {
    const { post } = await setup("github", GH_SECRET);
    const big = JSON.stringify(Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`f${i}`, "word ".repeat(400)]))); // ~90 KB
    expect(big.length).toBeGreaterThan(64 * 1024);
    expect((await post(big, { "x-hub-signature-256": gh(GH_SECRET, big) })).status).toBe(200);
    const plain = await post(big, { authorization: "Bearer send-key" });
    expect(plain.status).toBe(413);
    const huge = "x".repeat(600 * 1024);
    expect((await post(huge, { "x-hub-signature-256": gh(GH_SECRET, huge) })).status).toBe(413);
  });

  it("a signed request is parsed from exactly the signed bytes (unicode, odd whitespace)", async () => {
    const { post, raw } = await setup("github", GH_SECRET);
    const body = '{ "title" :  "Zoë 日本語 🎉" ,\n "message":"ok" }';
    expect((await post(Buffer.from(body), { "x-hub-signature-256": gh(GH_SECRET, Buffer.from(body)) })).status).toBe(200);
    expect((await storedBodies(raw))[0]).toBe(body);
  });
});

/** The stored request bodies, unpacked. */
async function storedBodies(raw: { prepare(sql: string): { all(): unknown[] } }, where = "1 = 1"): Promise<string[]> {
  const rows = raw.prepare(`SELECT body, body_gz FROM messages WHERE ${where}`).all() as { body: unknown; body_gz: number }[];
  return Promise.all(rows.map(async (r) => new TextDecoder().decode(await unpackBody(r.body, r.body_gz))));
}

describe("failed signatures are kept, with the reason", () => {
  it("a bad signature is refused to the sender and kept in Spam with why, never as a received message", async () => {
    const { post, count, failed } = await setup("github", GH_SECRET);
    const body = JSON.stringify({ title: "Hello", message: "from an attacker" });
    const r = await post(body, { "x-hub-signature-256": gh("wrong secret", body) });
    expect(r.status).toBe(401);
    expect(count()).toBe(0);
    const rows = failed();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "filtered", error_code: "invalid_signature", auth_via: "signature" });
    expect(rows[0].error_message).toMatch(/mismatch/i);
    expect(rows[0].body).toBe(body); // exactly what arrived, shown as untrusted
  });

  it("says what was wrong for a stale Standard Webhooks timestamp", async () => {
    const { post, failed } = await setup("standard", STD_SECRET);
    const body = JSON.stringify({ title: "x" });
    await post(body, Object.fromEntries(std(STD_SECRET, "msg_1", nowSec() - 3600, body).entries()));
    expect(failed()[0].error_message).toMatch(/5 minutes/);
  });

  it("requests with no credentials at all, or a plain wrong API key, are not stored", async () => {
    const { post, failed } = await setup("github", GH_SECRET);
    await post("{}", {});
    await post("{}", { authorization: "Bearer nope" });
    expect(failed()).toHaveLength(0);
  });

  it("is capped so a flood can't fill the database", async () => {
    const { post, failed } = await setup("github", GH_SECRET);
    for (let i = 0; i < 40; i++) expect((await post(`{"n":${i}}`, { "x-hub-signature-256": gh("wrong", "x") })).status).toBe(401);
    expect(failed()).toHaveLength(30);
  });
});

describe("URL keys", () => {
  it("a hook key works in the URL; a send key doesn't, and a hook key doesn't work in a header; read keys never post", async () => {
    const { post, count } = await setup("github", GH_SECRET);
    expect((await post('{"title":"x"}', {}, "?key=hook-key")).status).toBe(200);
    const sendInUrl = await post('{"title":"x"}', {}, "?key=send-key");
    expect(sendInUrl.status).toBe(403);
    expect(await code(sendInUrl)).toBe("wrong_key_scope");
    // It names the place in the Connect tab where a URL key is made.
    const again = (await (await post('{"title":"x"}', {}, "?key=send-key")).json()) as { error: { message: string } };
    expect(again.error.message).toBe("Only a URL key can be used in the address. Make one in the inbox's Connect tab, under Only a URL.");
    expect((await post('{"title":"x"}', { authorization: "Bearer hook-key" })).status).toBe(403);
    expect((await post('{"title":"x"}', {}, "?key=read-key")).status).toBe(403);
    expect(count()).toBe(1);
  });
});

describe("signing secret handling", () => {
  it("is stored sealed and never appears on the public inbox", async () => {
    const { env, raw } = await setup("github", GH_SECRET);
    expect((raw.prepare("SELECT signing_secret FROM mappings").get() as { signing_secret: string }).signing_secret).not.toContain(GH_SECRET);
    const inbox = (await getInboxById(env, "I"))!;
    expect(inbox.signing_scheme).toBe("github");
    expect(inbox.signing_configured).toBe(true);
    const json = JSON.stringify(publicInbox(inbox));
    expect(json).not.toContain(GH_SECRET);
    expect(json).not.toContain("_signing_secret");
    expect(json).not.toContain("v2:");
  });
});

describe("verified payloads aren't held to the limits meant for strangers", () => {
  // Like a GitHub issues event: a nested object far past 20,000 characters, full of links.
  const event = JSON.stringify({ action: "opened", issue: { title: "Crash", body: "trace ".repeat(5000), links: Array.from({ length: 30 }, (_, i) => `https://example.com/${i}`) } });
  const stored = async (raw: Parameters<typeof storedBodies>[0]) => (await storedBodies(raw, "status = 'received'"))[0];

  it("accepts a long, link-filled signed payload and keeps it whole, but not the same thing sent with a key", async () => {
    const { post, raw } = await setup("github", GH_SECRET);
    expect((await post(event, { "x-hub-signature-256": gh(GH_SECRET, event) })).status).toBe(200);
    expect(await stored(raw)).toBe(event);
    expect((await post(event, { authorization: "Bearer send-key" })).status).toBe(413);
  });

  it("keeps GitHub's form-encoded delivery as sent, verified over the bytes it signed", async () => {
    const { post, raw } = await setup("github", GH_SECRET);
    const form = new URLSearchParams({ payload: event }).toString();
    const r = await post(form, { "content-type": "application/x-www-form-urlencoded", "x-hub-signature-256": gh(GH_SECRET, form) });
    expect(r.status).toBe(200);
    expect(await stored(raw)).toBe(form);
  });

  it("runs rules over all of a big payload", async () => {
    const { post, raw } = await setup("github", GH_SECRET);
    const big = JSON.stringify({ action: "opened", ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, "word ".repeat(3000)])), tail: "x ".repeat(20_000) + "casino" });
    expect((await post(big, { "x-hub-signature-256": gh(GH_SECRET, big) })).status).toBe(200);
    raw.prepare(`INSERT INTO inbox_rules (id, inbox_id, stage, name, match_type, conditions_json, action_json, created_at)
      SELECT 'r', id, 'categorize', 'Blocked words', 'all', '[{"field":"body.*","op":"contains","value":"casino"}]', '{"type":"spam"}', 1 FROM mappings`).run();
    expect((await post(big, { "x-hub-signature-256": gh(GH_SECRET, big) })).status).toBe(200);
    expect(raw.prepare("SELECT status FROM messages ORDER BY rowid DESC LIMIT 1").get()).toEqual({ status: "filtered" });
  });

  it("says that signing is off when a signed request arrives at an inbox that doesn't check signatures", async () => {
    const { post, raw } = await setup("github", GH_SECRET);
    raw.prepare("UPDATE mappings SET signing_scheme = '', signing_secret = ''").run();
    const r = await post(event, { "x-hub-signature-256": gh(GH_SECRET, event) });
    expect(r.status).toBe(401);
    expect(((await r.json()) as { error: { message: string } }).error.message).toMatch(/signed webhooks are off/);
  });
});
