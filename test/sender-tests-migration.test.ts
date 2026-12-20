import { describe, expect, it } from "vitest";
import { addSenderTests, migrate } from "../worker/schema";
import { sqliteD1 } from "./helpers/d1";

/** A database with two accounts' inboxes, some of whose emails have gone out. */
async function database() {
  const { d1, raw } = sqliteD1();
  await migrate(d1);
  const inbox = raw.prepare(
    `INSERT INTO mappings (id, slug, name, mode, sender_email, sender_domain, forward_provider, forward_enabled, forward_to, user_id, receiver_email, verified_at, created_at, updated_at)
     VALUES (?, ?, 'Inbox', 'server', ?, ?, ?, 1, '[]', ?, '', 1, 1, 1)`,
  );
  inbox.run("m1", "s1", "contact@Example.com", "example.com", "cloudflare", "alice");
  inbox.run("m2", "s2", "hi@other.org", "other.org", "cloudflare", "bob");
  inbox.run("m3", "s3", "x@resend.dev", "resend.dev", "resend", "alice");
  inbox.run("m4", "s4", "contact@silent.com", "silent.com", "cloudflare", "alice");
  const msg = raw.prepare("INSERT INTO messages (id, mapping_id, status, forward_status, forward_to, subject, created_at) VALUES (?, ?, 'received', ?, ?, '', ?)");
  msg.run("a", "m1", "sent", '["Me@Gmail.com","you@gmail.com"]', 100);
  msg.run("b", "m1", "sent", '["me@gmail.com"]', 300);
  msg.run("c", "m1", "failed", '["nope@gmail.com"]', 400);
  msg.run("d", "m2", "sent", '["bob@gmail.com"]', 500);
  msg.run("e", "m3", "sent", '["resend@gmail.com"]', 600);
  msg.run("f", "m4", "failed", '["silent@gmail.com"]', 700);
  msg.run("g", "m1", "sent", "not json", 800);
  return { d1, raw };
}

const setting = (raw: ReturnType<typeof sqliteD1>["raw"], key: string) => {
  const row = raw.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? JSON.parse(row.value) : undefined;
};

describe("existing senders start out tested", () => {
  it("marks the domain an inbox sent from and the addresses it sent to, for each account, from what really went out", async () => {
    const { d1, raw } = await database();
    await addSenderTests(d1);
    expect(setting(raw, "u:alice:sender_tests")).toEqual({
      d: { "example.com": { ok: true, at: 300 } },
      e: { "me@gmail.com": { ok: true, at: 300 }, "you@gmail.com": { ok: true, at: 100 } },
    });
    expect(setting(raw, "u:bob:sender_tests")).toEqual({ d: { "other.org": { ok: true, at: 500 } }, e: { "bob@gmail.com": { ok: true, at: 500 } } });
    // Resend isn't tested here, a failed email proves nothing, and an inbox that never sent has nothing recorded.
    expect(JSON.stringify([...raw.prepare("SELECT key, value FROM settings WHERE key LIKE '%sender_tests'").all()])).not.toMatch(/resend|nope|silent/);
  });

  it("lists those addresses for their owner, without repeating one that is already there", async () => {
    const { d1, raw } = await database();
    raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('u:alice:sender_emails', ?, 0)").run(JSON.stringify([{ email: "me@gmail.com", added_at: 5 }]));
    await addSenderTests(d1);
    expect(setting(raw, "u:alice:sender_emails")).toEqual([{ email: "me@gmail.com", added_at: 5 }, { email: "you@gmail.com", added_at: 100 }]);
    expect(setting(raw, "u:bob:sender_emails")).toEqual([{ email: "bob@gmail.com", added_at: 500 }]);
  });

  it("keeps a test that is already recorded, and is safe to run again", async () => {
    const { d1, raw } = await database();
    const failure = { ok: false, at: 9, failure: { kind: "not_onboarded", message: "x", link: "onboard", at: 9 } };
    raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('u:alice:sender_tests', ?, 0)").run(JSON.stringify({ d: { "example.com": failure }, e: { "z@gmail.com": { ok: true, at: 1 } } }));
    await addSenderTests(d1);
    const once = setting(raw, "u:alice:sender_tests");
    expect(once.d["example.com"]).toEqual(failure);
    expect(Object.keys(once.e).sort()).toEqual(["me@gmail.com", "you@gmail.com", "z@gmail.com"]);
    await addSenderTests(d1);
    expect(setting(raw, "u:alice:sender_tests")).toEqual(once);
  });

  it("also reads the emails that went out as relay jobs, which is where every email since relays has been recorded", async () => {
    const { d1, raw } = await database();
    const job = raw.prepare("INSERT INTO relay_jobs (message_id, relay_id, type, name, state, updated_at) VALUES (?, 'email', 'email', ?, ?, 1)");
    raw.prepare("INSERT INTO messages (id, mapping_id, status, forward_to, subject, created_at) VALUES ('j1', 'm2', 'received', '[]', '', 900), ('j2', 'm2', 'received', '[]', '', 950), ('j3', 'm4', 'received', '[]', '', 960)").run();
    job.run("j1", "New@Gmail.com, second@gmail.com", "sent");
    job.run("j2", "failed@gmail.com", "failed");
    job.run("j3", "silent@gmail.com", "pending");
    await addSenderTests(d1);
    expect(setting(raw, "u:bob:sender_tests")).toEqual({
      d: { "other.org": { ok: true, at: 900 } },
      e: { "bob@gmail.com": { ok: true, at: 500 }, "new@gmail.com": { ok: true, at: 900 }, "second@gmail.com": { ok: true, at: 900 } },
    });
    expect(setting(raw, "u:alice:sender_tests").d).not.toHaveProperty("silent.com");
  });

  it("runs as part of the schema, and does nothing on a database that has sent nothing", async () => {
    const { d1, raw } = sqliteD1();
    await migrate(d1);
    expect(raw.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get()).toEqual({ value: "23" });
    expect(raw.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE '%sender_tests'").get()).toEqual({ n: 0 });
  });
});
