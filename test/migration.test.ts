import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addForwardProvider, migrate, migrateToInboxes } from "../worker/schema";
import { splitStatements } from "../worker/sql";
import { sqliteD1 } from "./helpers/d1";

const init = readFileSync(join(process.cwd(), "migrations/0001_init.sql"), "utf8");

/** A database exactly as the previous version left it: schema v1, one form that emailed a verified address, with history. */
async function v1Database() {
  const { d1, raw } = sqliteD1();
  for (const s of splitStatements(init)) raw.exec(s);
  raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('schema_version', '1', 0)").run();
  raw.prepare(
    `INSERT INTO mappings (id, slug, name, mode, sender_email, sender_domain, receiver_email, verified_at, created_at, updated_at)
     VALUES ('m1', 'slug-1', 'Portfolio', 'browser', 'contact@example.com', 'example.com', 'me@example.com', 1, 1, 1)`,
  ).run();
  raw.prepare("INSERT INTO api_keys (id, mapping_id, name, prefix, key_hash, created_at) VALUES ('k1', 'm1', 'Default', 'cmfr_abc', 'h', 1)").run();
  const msg = raw.prepare(
    `INSERT INTO messages (id, mapping_id, status, error_code, error_message, sender_email, receiver_email, subject, reply_to, payload, email_id, created_at)
     VALUES (?, 'm1', ?, ?, ?, 'contact@example.com', 'me@example.com', ?, 'ada@example.com', '[["name","Ada"]]', ?, ?)`,
  );
  msg.run("a", "sent", null, null, "Hello", "cf-1", 100);
  msg.run("b", "failed", "E_RECIPIENT_PLAN_RESTRICTED", "not verified", "Hello again", null, 200);
  msg.run("c", "filtered", "blocked_keyword", "Blocked keyword", "Spammy", null, 300);
  msg.run("d", "honeypot", "honeypot", "Honeypot field was filled", "", null, 400);
  return { d1, raw };
}

const rows = (raw: ReturnType<typeof sqliteD1>["raw"], sql: string) => raw.prepare(sql).all() as Record<string, unknown>[];

describe("migration to inboxes", () => {
  it("keeps every form emailing its old receiver and every message, as already-read history", async () => {
    const { d1, raw } = await v1Database();
    await migrate(d1);

    const [inbox] = rows(raw, "SELECT * FROM mappings");
    expect(inbox).toMatchObject({ id: "m1", name: "Portfolio", forward_enabled: 1, sender_email: "contact@example.com" });
    expect(JSON.parse(inbox.forward_to as string)).toEqual(["me@example.com"]);

    const byId = Object.fromEntries(rows(raw, "SELECT * FROM messages").map((m) => [m.id as string, m]));
    expect(Object.keys(byId).sort()).toEqual(["a", "b", "c", "d"]);
    expect(byId.a).toMatchObject({ status: "received", forward_status: "sent", email_id: "cf-1", read_at: 100, error_code: null });
    expect(byId.b).toMatchObject({ status: "received", forward_status: "failed", forward_error_code: "E_RECIPIENT_PLAN_RESTRICTED", error_code: null });
    expect(byId.c).toMatchObject({ status: "filtered", forward_status: null, error_code: "blocked_keyword" });
    expect(byId.d).toMatchObject({ status: "honeypot", forward_status: null });
    expect(JSON.parse(byId.a.forward_to as string)).toEqual(["me@example.com"]);
    expect(byId.a.forward_from).toBe("contact@example.com");
    expect(byId.a.subject).toBe("Hello");
    expect(byId.a.payload).toBe('[["name","Ada"]]');
  });

  it("does not touch the mappings or api_keys tables' rows (no cascade from the rebuild)", async () => {
    const { d1, raw } = await v1Database();
    await migrate(d1);
    expect(rows(raw, "SELECT id FROM mappings")).toHaveLength(1);
    expect(rows(raw, "SELECT id FROM api_keys")).toHaveLength(1);
    // And deleting the inbox still cascades to the rebuilt messages table.
    raw.exec("DELETE FROM mappings WHERE id = 'm1'");
    expect(rows(raw, "SELECT id FROM messages")).toHaveLength(0);
  });

  it("can run again without damage (an interrupted deploy, or `d1 migrations apply` run by hand)", async () => {
    const { d1, raw } = await v1Database();
    await migrate(d1);
    raw.prepare("UPDATE messages SET read_at = NULL, starred = 1 WHERE id = 'a'").run();
    await migrateToInboxes(d1);
    await migrateToInboxes(d1);
    expect(rows(raw, "SELECT id FROM messages")).toHaveLength(4);
    expect(rows(raw, "SELECT read_at, starred FROM messages WHERE id = 'a'")[0]).toEqual({ read_at: null, starred: 1 });
    expect(JSON.parse(rows(raw, "SELECT forward_to FROM mappings")[0].forward_to as string)).toEqual(["me@example.com"]);
  });

  it("is not redone for an inbox created after the migration without forwarding", async () => {
    const { d1, raw } = await v1Database();
    await migrate(d1);
    raw.prepare(
      `INSERT INTO mappings (id, slug, name, mode, sender_email, sender_domain, receiver_email, verified_at, created_at, updated_at)
       VALUES ('m2', 'slug-2', 'Support', 'server', '', '', '', 0, 2, 2)`,
    ).run();
    await migrateToInboxes(d1);
    expect(rows(raw, "SELECT forward_enabled, forward_to FROM mappings WHERE id = 'm2'")[0]).toEqual({ forward_enabled: 0, forward_to: "[]" });
  });

  it("builds a fresh database straight to the new shape", async () => {
    const { d1, raw } = sqliteD1();
    await migrate(d1);
    expect(rows(raw, "SELECT value FROM settings WHERE key = 'schema_version'")[0].value).toBe("23");
    raw.prepare(
      `INSERT INTO mappings (id, slug, name, mode, sender_email, sender_domain, receiver_email, verified_at, created_at, updated_at)
       VALUES ('m1', 's', 'X', 'server', '', '', '', 0, 1, 1)`,
    ).run();
    raw.prepare("INSERT INTO messages (id, mapping_id, status, created_at) VALUES ('x', 'm1', 'received', 1)").run();
    expect(() => raw.prepare("INSERT INTO messages (id, mapping_id, status, created_at) VALUES ('y', 'm1', 'sent', 1)").run()).toThrow(); // old status is gone
  });
});

describe("migration to forward providers (v3)", () => {
  it("keeps every existing inbox on Cloudflare, on a fresh database and when upgraded", async () => {
    const { d1, raw } = await v1Database();
    await migrate(d1);
    expect(rows(raw, "SELECT forward_provider FROM mappings")[0].forward_provider).toBe("cloudflare");
    const fresh = sqliteD1();
    await migrate(fresh.d1);
    expect(rows(fresh.raw, "PRAGMA table_info(mappings)").some((c) => c.name === "forward_provider")).toBe(true);
  });

  it("is safe to run again", async () => {
    const { d1 } = await v1Database();
    await migrate(d1);
    await addForwardProvider(d1);
    await addForwardProvider(d1);
  });
});
