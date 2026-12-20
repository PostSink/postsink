import { describe, expect, it } from "vitest";
import { ingest } from "../worker/routes/ingest";
import { readApi } from "../worker/routes/read";
import { migrate } from "../worker/schema";
import { sha256Hex } from "../worker/crypto";
import { parseInboxInput, rowToInbox, rowToKey, type InboxRow } from "../worker/inboxes";
import type { Env } from "../worker/env";
import { sqliteD1 } from "./helpers/d1";
import { buildCsv, safeCell, type ExportRow } from "../src/lib/csv";

const ctx = { waitUntil: (p: Promise<unknown>) => void p.catch(() => {}), passThroughOnException() {} } as unknown as ExecutionContext;

async function setup() {
  const { d1, raw } = sqliteD1();
  await migrate(d1);
  const env = { DB: d1 } as unknown as Env;
  const inbox = (id: string, slug: string) =>
    raw.prepare(`INSERT INTO mappings (id, slug, name, mode, kind, sender_email, sender_domain, receiver_email, verified_at, created_at, updated_at) VALUES (?, ?, ?, 'server', 'webhook', '', '', '', 0, 1, 1)`).run(id, slug, id);
  const key = async (id: string, inboxId: string, secret: string, scope: string) =>
    raw.prepare("INSERT INTO api_keys (id, mapping_id, name, scope, prefix, key_hash, created_at) VALUES (?, ?, 'k', ?, ?, ?, 1)").run(id, inboxId, scope, secret.slice(0, 5), await sha256Hex(secret));
  inbox("A", "slug-a"); inbox("B", "slug-b");
  await key("k1", "A", "send-key-A", "send"); await key("k2", "A", "read-key-A", "read"); await key("k3", "B", "read-key-B", "read");
  const post = (slug: string, key: string, body: unknown) => ingest.request(`/send/${slug}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }, env, ctx);
  const get = (path: string, key: string, init: RequestInit = {}) => readApi.request(path, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" } }, env, ctx);
  return { env, raw, post, get };
}

describe("key scopes", () => {
  it("a send key posts; a read key can't", async () => {
    const { post } = await setup();
    expect((await post("slug-a", "send-key-A", { title: "hi" })).status).toBe(200);
    const r = await post("slug-a", "read-key-A", { title: "hi" });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("wrong_key_scope");
  });

  it("a read key lists and marks read; a send key can't read; another inbox's read key can't read this one", async () => {
    const { post, get } = await setup();
    await post("slug-a", "send-key-A", { title: "one", message: "first" });
    await post("slug-a", "send-key-A", { title: "two", message: "second" });

    const list = (await (await get("/slug-a/messages", "read-key-A")).json()) as { messages: { id: string; read: boolean; fields: Record<string, string>; subject: string }[]; next_before: string | null };
    expect(list.messages).toHaveLength(2);
    expect(list.messages[0].fields.title).toBeDefined();
    expect(list.next_before).toBeNull();

    expect((await get("/slug-a/messages", "send-key-A")).status).toBe(403);
    expect((await get("/slug-a/messages", "read-key-B")).status).toBe(401);
    expect((await get("/slug-a/messages", "nope")).status).toBe(401);

    const id = list.messages[0].id;
    expect((await get(`/slug-a/messages/${id}`, "read-key-B")).status).toBe(401);
    expect((await get(`/slug-a/messages/${id}`, "read-key-A", { method: "PATCH", body: JSON.stringify({ read: true }) })).status).toBe(200);
    const unread = (await (await get("/slug-a/messages?unread=1", "read-key-A")).json()) as { messages: unknown[] };
    expect(unread.messages).toHaveLength(1);
  });

  it("pages with a cursor and sets no CORS headers", async () => {
    const { post, get } = await setup();
    for (let i = 0; i < 3; i++) await post("slug-a", "send-key-A", { title: `m${i}` });
    const res = await get("/slug-a/messages?limit=2", "read-key-A");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    const first = (await res.json()) as { messages: { id: string }[]; next_before: string };
    expect(first.messages).toHaveLength(2);
    const second = (await (await get(`/slug-a/messages?limit=2&before=${first.next_before}`, "read-key-A")).json()) as { messages: { id: string }[]; next_before: string | null };
    expect(second.messages).toHaveLength(1);
    expect(second.next_before).toBeNull();
    expect(new Set([...first.messages, ...second.messages].map((m) => m.id)).size).toBe(3);
  });
});

describe("daily cap", () => {
  it("is 200 a day on a website form and none on an inbox posted to with a key, unless set", () => {
    expect(parseInboxInput({ name: "x", mode: "browser", allowed_origins: ["https://a.com"] }).daily_limit).toBe(200);
    expect(parseInboxInput({ name: "x", mode: "server", kind: "webhook" }).daily_limit).toBe(0);
    expect(parseInboxInput({ name: "x", mode: "server" }).daily_limit).toBe(0);
    expect(parseInboxInput({ name: "x", mode: "server", daily_limit: 500 }).daily_limit).toBe(500);
    // An inbox keeps the cap it has; only a new one gets the default.
    const existing = { ...parseInboxInput({ name: "x", mode: "server", daily_limit: 200 }), id: "i" } as never;
    expect(parseInboxInput({ name: "y" }, existing).daily_limit).toBe(200);
  });
});

describe("inbox kind", () => {
  it("is only a label: parsing keeps filters and defaults by mode", () => {
    expect(parseInboxInput({ name: "x", mode: "browser", allowed_origins: ["https://a.com"] }).kind).toBe("form");
    expect(parseInboxInput({ name: "x", mode: "server" }).kind).toBe("generic");
    expect(parseInboxInput({ name: "x", mode: "server", kind: "webhook" }).kind).toBe("webhook");
    expect(() => parseInboxInput({ name: "x", mode: "server", kind: "bogus" })).toThrow();
    const before = parseInboxInput({ name: "x", mode: "server", filters: { requiredFields: ["a"] } });
    const existing = { ...before, id: "i", kind: "generic" } as never;
    const after = parseInboxInput({ kind: "webhook" }, existing);
    expect(after.filters).toEqual(before.filters); // changing kind never re-applies presets
    void rowToInbox as unknown as (r: InboxRow) => void;
  });

  it("migration v4 labels website inboxes as forms and everything else general, touching nothing else", async () => {
    const { d1, raw } = sqliteD1();
    const { readFileSync } = await import("node:fs");
    const { splitStatements } = await import("../worker/sql");
    for (const s of splitStatements(readFileSync("migrations/0001_init.sql", "utf8"))) raw.exec(s);
    raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('schema_version', '3', 0)").run();
    // (v2 and v3 columns are added by running the real migrations from version 1)
    raw.prepare("UPDATE settings SET value = '1' WHERE key = 'schema_version'").run();
    raw.prepare(`INSERT INTO mappings (id, slug, name, mode, filters, verified_at, created_at, updated_at, sender_email, sender_domain, receiver_email) VALUES ('f', 's1', 'Form', 'browser', '{"requiredFields":["email"]}', 1, 1, 1, '', '', ''), ('b', 's2', 'Backend', 'server', '{"requiredFields":["email"]}', 1, 1, 1, '', '', '')`).run();
    raw.prepare("INSERT INTO api_keys (id, mapping_id, name, prefix, key_hash, created_at) VALUES ('k', 'b', 'Default', 'cmfr_', 'h', 1)").run();
    await migrate(d1);
    const kinds = Object.fromEntries((raw.prepare("SELECT id, kind, filters FROM mappings").all() as { id: string; kind: string; filters: string }[]).map((r) => [r.id, r]));
    expect(kinds.f.kind).toBe("form");
    expect(kinds.b.kind).toBe("generic");
    expect(kinds.b.filters).toBe('{"requiredFields":["email"]}');
    expect((raw.prepare("SELECT scope FROM api_keys").get() as { scope: string }).scope).toBe("send");
  });
});

describe("CSV export", () => {
  const row = (over: Partial<ExportRow>): ExportRow => ({ id: "1", inbox_name: "Support", status: "received", read_at: null, starred: 0, subject: "s", reply_to: null, payload: "[]", forward_status: null, country: null, origin: null, created_at: 0, ...over });

  it("neutralises formulas typed by strangers", () => {
    expect(safeCell("=HYPERLINK(\"http://evil\")")).toBe("'=HYPERLINK(\"http://evil\")");
    for (const v of ["+1", "-2", "@x", "\tx", "\rx"]) expect(safeCell(v).startsWith("'")).toBe(true);
    expect(safeCell("hello")).toBe("hello");
    const csv = buildCsv([row({ payload: JSON.stringify([["name", "=cmd|' /C calc'!A0"], ["note", "ok"], ["status", "failed"]]) })]);
    expect(csv.split("\r\n")[0]).toContain(",folder,"); // a webhook's own `status` field is a normal column, not shadowed
    expect(csv).toContain("'=cmd|' /C calc'!A0");
    expect(csv).not.toMatch(/,=cmd/);
  });

  it("has one column per field seen, quotes commas/newlines, and starts with a BOM", () => {
    const csv = buildCsv([
      row({ id: "a", payload: JSON.stringify([["name", "Ada, L."], ["message", "line1\nline2"]]) }),
      row({ id: "b", payload: JSON.stringify([["name", "Bob"], ["plan", "pro"]]) }),
    ]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const [header, a, b] = csv.slice(1).trim().split("\r\n").length === 3 ? csv.slice(1).trim().split("\r\n") : [csv, "", ""];
    expect(header.endsWith(",id,name,message,plan")).toBe(true);
    expect(a).toContain('"Ada, L."');
    expect(csv).toContain('"line1\nline2"');
    expect(b).toContain(",Bob,,pro");
  });

  it("a field named like a fixed column doesn't overwrite it", () => {
    const csv = buildCsv([row({ subject: "real", payload: JSON.stringify([["subject", "typed by sender"]]) })]);
    expect(csv.split("\r\n")[0]).toContain("field:subject");
    expect(csv).toContain("real");
    expect(csv).toContain("typed by sender");
  });
});

describe("key rows", () => {
  it("keeps each scope, so a URL key isn't listed as a send key", () => {
    expect(["send", "read", "hook"].map((scope) => rowToKey({ scope }).scope)).toEqual(["send", "read", "hook"]);
  });
});
