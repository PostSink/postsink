// The message list and the sidebar's counts read one account's messages through per-folder indexes (schema.ts, version 17).
// These check that what they return is exactly what a plain query over every message would.

import { describe, expect, it } from "vitest";
import { admin } from "../worker/routes/admin";
import { migrate } from "../worker/schema";
import type { Env } from "../worker/env";
import type { InboxWithStats, MessageRecord } from "../shared/types";
import { sqliteD1 } from "./helpers/d1";
import { STAT_CAP } from "../worker/inboxes";

async function setup() {
  const { d1, raw } = sqliteD1();
  await migrate(d1);
  const env = { DB: d1 } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const login = await admin.request("/setup", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify({ password: "a-long-test-password" }) }, env, ctx);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const dash = async <T = any>(path: string, method = "GET", body?: unknown) => {
    const r = await admin.request(path, { method, headers: { cookie, origin: "http://localhost", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env, ctx);
    return (await r.json()) as T;
  };
  /** How many trips to the database a request makes one after another. */
  const trips = async (path: string) => {
    let done = 0, most = 0;
    const slow = (s: D1PreparedStatement): D1PreparedStatement => new Proxy(s, {
      get: (t, name) => {
        const real = (t as unknown as Record<string | symbol, (...a: unknown[]) => unknown>)[name];
        if (name === "bind") return (...a: unknown[]) => slow(real(...a) as D1PreparedStatement);
        return async (...a: unknown[]) => {
          const mine = done + 1;
          await new Promise((r) => setTimeout(r, 5));
          done = Math.max(done, mine);
          most = Math.max(most, mine);
          return real(...a);
        };
      },
    });
    const r = await admin.request(path, { headers: { cookie } }, { DB: { prepare: (sql: string) => slow(d1.prepare(sql)) } } as unknown as Env, ctx);
    expect(r.status).toBe(200);
    return most;
  };
  return { d1, raw, dash, trips };
}

/** The same random messages every run. */
function random(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

const FOLDERS: [string, string][] = [
  ["inbox", "status = 'received' AND archived_at IS NULL AND trashed_at IS NULL"],
  ["archived", "status = 'received' AND archived_at IS NOT NULL AND trashed_at IS NULL"],
  ["all", "status = 'received' AND trashed_at IS NULL"],
  ["starred", "status = 'received' AND starred = 1 AND trashed_at IS NULL"],
  ["spam", "status <> 'received' AND trashed_at IS NULL"],
  ["failed", "status = 'received' AND trashed_at IS NULL AND id IN (SELECT message_id FROM relay_jobs WHERE state = 'failed')"],
  ["trash", "trashed_at IS NOT NULL"],
];

describe("the message list", () => {
  it("pages through each folder exactly as a plain query over every message would", async () => {
    const w = await setup();
    const ids: string[] = [];
    for (const name of ["One", "Two", "Three"]) ids.push((await w.dash("/inboxes", "POST", { name, mode: "server" })).inbox.id);
    const rnd = random(7);
    const add = w.raw.prepare("INSERT INTO messages (id, mapping_id, status, payload, subject, read_at, archived_at, starred, trashed_at, created_at) VALUES (?, ?, ?, '[]', ?, ?, ?, ?, ?, ?)");
    const job = w.raw.prepare("INSERT INTO relay_jobs (message_id, relay_id, type, name, state, updated_at) VALUES (?, 'd1', 'webhook', 'Hook', ?, 1)");
    for (let i = 0; i < 400; i++) {
      // Most of it in one inbox, as when one form is busy and the others are quiet.
      const inbox = ids[rnd() < 0.8 ? 0 : rnd() < 0.5 ? 1 : 2];
      const status = rnd() < 0.2 ? "filtered" : "received";
      const id = `m${String(i).padStart(4, "0")}`;
      add.run(id, inbox, status, rnd() < 0.3 ? `needle ${i}` : `hay ${i}`, rnd() < 0.6 ? 1 : null, rnd() < 0.2 ? 1 : null, rnd() < 0.1 ? 1 : 0, rnd() < 0.1 ? 5 : null, 1_000_000 + i * 1000);
      if (rnd() < 0.1) job.run(id, rnd() < 0.6 ? "failed" : "sent");
    }
    // A failing relay that is then sent clears the mark; the triggers keep it up to date.
    w.raw.prepare("UPDATE relay_jobs SET state = 'sent' WHERE message_id = (SELECT MIN(message_id) FROM relay_jobs WHERE state = 'failed')").run();

    const expected = (folder: string, extra: string, inbox?: string) =>
      (w.raw.prepare(`SELECT id FROM messages WHERE ${folder}${extra}${inbox ? " AND mapping_id = ?" : ""} ORDER BY created_at DESC`).all(...(inbox ? [inbox] : [])) as { id: string }[]).map((r) => r.id);
    const listed = async (query: string) => {
      const out: string[] = [];
      let before: number | null = null;
      for (let page = 0; page < 200; page++) {
        const r: { messages: MessageRecord[]; next_before: number | null } = await w.dash(`/messages?limit=7&${query}${before ? `&before=${before}` : ""}`);
        out.push(...r.messages.map((m) => m.id));
        if (!r.next_before) break;
        before = r.next_before;
      }
      return out;
    };
    for (const [folder, sql] of FOLDERS) {
      for (const unread of [false, true]) {
        for (const inbox of [undefined, ids[0], ids[2]]) {
          const extra = unread ? " AND read_at IS NULL" : "";
          const query = `folder=${folder}${unread ? "&unread=1" : ""}${inbox ? `&inbox=${inbox}` : ""}`;
          const want = expected(sql, extra, inbox);
          expect(await listed(query), query).toEqual(want);
        }
      }
    }
    expect(await listed("folder=inbox&search=needle")).toEqual(expected("status = 'received' AND archived_at IS NULL AND trashed_at IS NULL AND subject LIKE 'needle%'", ""));
  });

  it("counts each folder in the sidebar, up to a cap, and every message only when asked", async () => {
    const w = await setup();
    const id = (await w.dash("/inboxes", "POST", { name: "Busy", mode: "server" })).inbox.id;
    const add = w.raw.prepare("INSERT INTO messages (id, mapping_id, status, payload, read_at, created_at) VALUES (?, ?, ?, '[]', ?, ?)");
    for (let i = 0; i < STAT_CAP + 5; i++) add.run(`s${i}`, id, "filtered", null, i);
    for (let i = 0; i < 3; i++) add.run(`r${i}`, id, "received", i === 0 ? 1 : null, 10_000 + i);
    // A message in Trash counts nowhere.
    add.run("t0", id, "received", null, 20_000);
    w.raw.prepare("UPDATE messages SET trashed_at = 1 WHERE id = 't0'").run();
    const stats = async (q = "") => (await w.dash<{ inboxes: InboxWithStats[] }>(`/inboxes${q}`)).inboxes[0].stats;
    expect(await stats()).toMatchObject({ total: null, unread: 2, spam: STAT_CAP, relay_failed: 0, last_at: 10_002 });
    expect(await stats("?totals=1")).toMatchObject({ total: 3 });
  });

  it("keeps each category's unread posts right through everything that can happen to a post", async () => {
    const w = await setup();
    const { inbox } = await w.dash("/inbox");
    const cats: string[] = [];
    for (const name of ["Leads", "Billing", "Jobs"]) cats.push((await w.dash(`/inboxes/${inbox.id}/categories`, "POST", { name })).category.id);
    const add = w.raw.prepare("INSERT INTO messages (id, mapping_id, status, payload, read_at, archived_at, created_at) VALUES (?, ?, ?, '[]', ?, ?, ?)");
    const file = w.raw.prepare("INSERT INTO message_categories (message_id, category_id, at) VALUES (?, ?, ?)");
    const rnd = random(11);
    const ids = Array.from({ length: 80 }, (_, i) => `c${String(i).padStart(3, "0")}`);
    ids.forEach((id, i) => {
      add.run(id, inbox.id, rnd() < 0.1 ? "filtered" : "received", rnd() < 0.4 ? 1 : null, rnd() < 0.1 ? 1 : null, 1000 + i);
      for (const c of cats) if (rnd() < 0.5) file.run(id, c, 1000 + i);
    });
    const check = async (after: string) => {
      const { categories } = await w.dash("/inbox");
      for (const c of cats) {
        const want = (w.raw.prepare(
          `SELECT m.id FROM messages m JOIN message_categories mc ON mc.message_id = m.id
           WHERE mc.category_id = ? AND m.read_at IS NULL AND m.status = 'received' AND m.archived_at IS NULL AND m.trashed_at IS NULL ORDER BY m.created_at DESC`,
        ).all(c) as { id: string }[]).map((r) => r.id);
        expect(categories.find((x: { id: string }) => x.id === c).unread, after).toBe(want.length);
        expect((await w.dash(`/messages?limit=100&unread=1&category=${c}`)).messages.map((m: MessageRecord) => m.id), after).toEqual(want);
      }
    };
    await check("stored");
    for (const action of ["read", "unread", "archive", "unarchive", "trash", "restore", "spam", "not_spam", "delete"]) {
      const some = ids.filter(() => rnd() < 0.3);
      const were = (w.raw.prepare(`SELECT COUNT(*) AS n FROM messages WHERE status = 'received' AND id IN (SELECT value FROM json_each(?))`).get(JSON.stringify(some)) as { n: number }).n;
      const { count } = await w.dash("/messages/bulk", "POST", { ids: some, action });
      if (action === "spam") expect(count).toBe(were);
      await check(action);
    }
    const left = (w.raw.prepare("SELECT id FROM messages").all() as { id: string }[]).map((r) => r.id);
    await w.dash("/messages/bulk/categories", "POST", { ids: left.slice(0, 20), add: [cats[0]], remove: [cats[1]] });
    await check("filed by hand");
    await w.dash("/messages/read-all", "POST", { category: cats[0] });
    await check("all read");
  });

  it("fills in the unread mark for posts filed before there was one", async () => {
    const w = await setup();
    const { inbox } = await w.dash("/inbox");
    const c = (await w.dash(`/inboxes/${inbox.id}/categories`, "POST", { name: "Leads" })).category.id;
    for (const t of ["trg_messages_unread", "trg_message_categories_unread"]) w.raw.exec(`DROP TRIGGER ${t}`);
    w.raw.exec("DROP INDEX idx_message_categories_unread; ALTER TABLE message_categories DROP COLUMN unread; UPDATE settings SET value = '26' WHERE key = 'schema_version'");
    for (const [id, read] of [["a", null], ["b", 1], ["c", null]] as const) {
      w.raw.prepare("INSERT INTO messages (id, mapping_id, status, payload, read_at, created_at) VALUES (?, ?, 'received', '[]', ?, 1)").run(id, inbox.id, read);
      w.raw.prepare("INSERT INTO message_categories (message_id, category_id, at) VALUES (?, ?, 1)").run(id, c);
    }
    await migrate(w.d1);
    expect((await w.dash("/inbox")).categories[0].unread).toBe(2);
  });

  it("lists one source's posts, in each folder", async () => {
    const w = await setup();
    const { inbox } = await w.dash("/inbox");
    const source = async (name: string) => (await w.dash(`/inboxes/${inbox.id}/sources`, "POST", { type: "key", name })).source.id;
    const [one, two] = [await source("One"), await source("Two")];
    const add = w.raw.prepare("INSERT INTO messages (id, mapping_id, source_id, status, payload, read_at, archived_at, created_at) VALUES (?, ?, ?, 'received', '[]', ?, ?, ?)");
    for (let i = 0; i < 60; i++) add.run(`x${i}`, inbox.id, i % 7 === 0 ? one : i % 7 === 1 ? null : two, i % 3 ? 1 : null, i % 5 === 0 ? 1 : null, i);
    for (const [folder, sql] of FOLDERS) {
      const want = (w.raw.prepare(`SELECT id FROM messages WHERE ${sql} AND source_id = ? ORDER BY created_at DESC`).all(one) as { id: string }[]).map((r) => r.id);
      expect((await w.dash(`/messages?limit=100&folder=${folder}&source=${one}`)).messages.map((m: MessageRecord) => m.id), folder).toEqual(want);
    }
  });

  it("asks the database everything at once: signing in, then one trip", async () => {
    const w = await setup();
    const { inbox } = await w.dash("/inbox");
    w.raw.prepare("INSERT INTO messages (id, mapping_id, status, payload, read_at, created_at) VALUES ('m', ?, 'received', '[]', 1, 1)").run(inbox.id);
    expect(await w.trips("/messages")).toBe(2);
    expect(await w.trips("/messages/m")).toBe(2);
    expect(await w.trips("/inboxes")).toBe(2);
    expect(await w.trips("/inbox")).toBe(3); // the inbox, then what is in it
  });
});
