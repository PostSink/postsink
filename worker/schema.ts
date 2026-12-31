import { SPAM } from "./spam-status";
import type { Env } from "./env";
import { splitStatements } from "./sql";
import init from "../migrations/0001_init.sql";
import { convertToRules, filtersToRules } from "./legacy-rules";
import { relayFailedSql } from "./relay-state";
import { newShortAddress } from "./address";

/**
 * The Worker creates/updates its own tables on first use, so the deploy needs no separate
 * `d1 migrations apply` step (the Deploy to Cloudflare flow provisions the database during
 * `wrangler deploy`, i.e. after any pre-deploy command would have run).
 *
 * Version 1 is `migrations/0001_init.sql` (every statement idempotent, because `wrangler d1 migrations apply` may
 * have run it already). Later versions are code, not .sql files, because they have to look at the current shape of a
 * table first: an `ALTER TABLE ADD COLUMN` can't be written as `IF NOT EXISTS`, and the same step must be safe to
 * run again if a deploy is interrupted or a database was touched by hand.
 *
 * Naming note: an "inbox" is stored in the table that was created as `mappings` and is still called that in SQL
 * (`messages.mapping_id`, `api_keys.mapping_id`). Renaming it would mean dropping a table that other tables cascade
 * from, which is not worth the risk for a cosmetic change.
 *
 * An inbox's addresses (`mappings.slug` and `short`) are made once. No step may change or remake one: they are in people's
 * forms and webhooks, which would stop working. test/inbox-address-kept.test.ts tries every step for it.
 */
export const MIGRATIONS: { version: number; run: (db: D1Database, env?: Env) => Promise<void> }[] = [
  { version: 1, run: (db) => runStatements(db, splitStatements(init)) },
  { version: 2, run: migrateToInboxes },
  { version: 3, run: addForwardProvider },
  { version: 4, run: addKindAndKeyScope },
  { version: 5, run: addSigning },
  { version: 6, run: addDestinations },
  { version: 7, run: addForwardRecord },
  { version: 8, run: addPackedPayload },
  { version: 9, run: addMessageKind },
  { version: 10, run: addDeliveryHistory },
  { version: 11, run: addStoredRequestAndRelays },
  { version: 12, run: addInboxOwner },
  { version: 13, run: addBucketStorage },
  { version: 14, run: addInboxRules },
  { version: 15, run: addCheckStage },
  { version: 16, run: addPhoneDevices },
  { version: 17, run: addListIndexes },
  { version: 18, run: addSenderTests },
  { version: 19, run: addSenderTests },
  { version: 20, run: addTrash },
  { version: 21, run: addHeldMessages },
  { version: 22, run: addBrowserPush },
  { version: 23, run: addShardMap },
  { version: 24, run: addShortAddresses },
  { version: 25, run: addSourcesAndCategories },
  { version: 26, run: addAgentKeys },
  { version: 27, run: addCategoryUnread },
];

const VERSION_KEY = "schema_version";
const pending = new WeakMap<object, Promise<void>>();

const runStatements = async (db: D1Database, statements: string[]) => {
  await db.batch(statements.map((s) => db.prepare(s)));
};

async function columnsOf(db: D1Database, table: string): Promise<Set<string>> {
  const r = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  return new Set(r.results.map((c) => c.name));
}

/**
 * Version 2: from "forms that email a verified address" to "inboxes that optionally forward".
 *
 * - `mappings` gains `forward_enabled` / `forward_to`. Every existing form keeps emailing its old receiver, so
 *   running `npm run update` never silently stops anyone's mail. `receiver_email` stays (NOT NULL) and is `''`
 *   for inboxes made afterwards; `sender_email` is `''` for an inbox that has never forwarded.
 * - `messages` is rebuilt, because a CHECK constraint can't be widened in place: `status` is now
 *   received/filtered/honeypot, and delivery moves to its own `forward_*` columns. Old "sent" rows become
 *   received + forwarded, old "failed" rows become received + forward failed, and all of them count as already read.
 *   Nothing references `messages`, so the rebuild can't cascade into other tables; `mappings` is never dropped.
 *
 * Each step checks the table first and each runs as one atomic batch.
 */
export async function migrateToInboxes(db: D1Database): Promise<void> {
  if (!(await columnsOf(db, "mappings")).has("forward_to")) {
    await db.batch([
      db.prepare("ALTER TABLE mappings ADD COLUMN forward_enabled INTEGER NOT NULL DEFAULT 0"),
      db.prepare("ALTER TABLE mappings ADD COLUMN forward_to TEXT NOT NULL DEFAULT '[]'"),
      db.prepare("UPDATE mappings SET forward_to = json_array(receiver_email), forward_enabled = 1 WHERE receiver_email <> ''"),
    ]);
  }

  if (!(await columnsOf(db, "messages")).has("read_at")) {
    await runStatements(db, [
      "DROP TABLE IF EXISTS messages_v2",
      `CREATE TABLE messages_v2 (
        id                    TEXT PRIMARY KEY,
        mapping_id            TEXT NOT NULL REFERENCES mappings(id) ON DELETE CASCADE,
        status                TEXT NOT NULL CHECK (status IN ('received','filtered','honeypot')),
        is_test               INTEGER NOT NULL DEFAULT 0,
        read_at               INTEGER,
        starred               INTEGER NOT NULL DEFAULT 0,
        error_code            TEXT,
        error_message         TEXT,
        subject               TEXT NOT NULL DEFAULT '',
        reply_to              TEXT,
        payload               TEXT NOT NULL DEFAULT '[]',
        forward_status        TEXT CHECK (forward_status IN ('sent','failed')),
        forward_from          TEXT NOT NULL DEFAULT '',
        forward_to            TEXT NOT NULL DEFAULT '[]',
        forward_error_code    TEXT,
        forward_error_message TEXT,
        email_id              TEXT,
        visitor_hash          TEXT,
        country               TEXT,
        origin                TEXT,
        user_agent            TEXT,
        auth_via              TEXT,
        duration_ms           INTEGER,
        created_at            INTEGER NOT NULL
      )`,
      `INSERT INTO messages_v2 (id, mapping_id, status, is_test, read_at, starred, error_code, error_message, subject, reply_to, payload,
         forward_status, forward_from, forward_to, forward_error_code, forward_error_message, email_id, visitor_hash, country, origin,
         user_agent, auth_via, duration_ms, created_at)
       SELECT id, mapping_id,
         CASE WHEN status IN ('sent','failed') THEN 'received' ELSE status END,
         is_test, created_at, 0,
         CASE WHEN status IN ('filtered','honeypot') THEN error_code END,
         CASE WHEN status IN ('filtered','honeypot') THEN error_message END,
         subject, reply_to, payload,
         CASE WHEN status IN ('sent','failed') THEN status END,
         sender_email,
         CASE WHEN receiver_email <> '' THEN json_array(receiver_email) ELSE '[]' END,
         CASE WHEN status = 'failed' THEN error_code END,
         CASE WHEN status = 'failed' THEN error_message END,
         email_id, visitor_hash, country, origin, user_agent, auth_via, duration_ms, created_at
       FROM messages`,
      "DROP TABLE messages",
      "ALTER TABLE messages_v2 RENAME TO messages",
      "CREATE INDEX IF NOT EXISTS idx_messages_mapping_created ON messages(mapping_id, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages(mapping_id, read_at, created_at DESC)",
    ]);
  }
}

/** Version 3: which service sends an inbox's email copies. Every existing inbox keeps using Cloudflare. */
export async function addForwardProvider(db: D1Database): Promise<void> {
  if ((await columnsOf(db, "mappings")).has("forward_provider")) return;
  await db.prepare("ALTER TABLE mappings ADD COLUMN forward_provider TEXT NOT NULL DEFAULT 'cloudflare'").run();
}

/**
 * Version 4: what an inbox is for (`kind`), and what an API key may do (`scope`).
 * Existing website forms become `form`; everything else (backends, scripts) becomes `generic`, because before this an
 * inbox in server mode was mostly a backend posting contact forms. No filter or setting is touched: kind is only a label
 * for how the dashboard shows the inbox. Every existing key keeps working as a `send` key.
 */
export async function addDestinations(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS destinations (
      id          TEXT PRIMARY KEY,
      mapping_id  TEXT NOT NULL,
      type        TEXT NOT NULL,
      name        TEXT NOT NULL,
      summary     TEXT NOT NULL,
      config      TEXT NOT NULL,
      enabled     INTEGER NOT NULL DEFAULT 1,
      rules       TEXT NOT NULL DEFAULT '[]',
      last_status TEXT,
      last_error  TEXT,
      last_at     INTEGER,
      created_at  INTEGER NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_destinations_mapping ON destinations(mapping_id)"),
  ]);
  if (!(await columnsOf(db, "mappings")).has("forward_rules")) await db.prepare("ALTER TABLE mappings ADD COLUMN forward_rules TEXT NOT NULL DEFAULT '[]'").run();
}

/**
 * Version 7: "any or all" for an inbox's email conditions, and a per-message record of where it went: whether the email
 * copy was held back by those conditions, and what happened at each chat / push destination. Messages stored before
 * this have no such record. (Plain new columns: widening the CHECK on `forward_status` would mean rebuilding the table.)
 */
export async function addForwardRecord(db: D1Database): Promise<void> {
  if (!(await columnsOf(db, "mappings")).has("forward_match")) await db.prepare("ALTER TABLE mappings ADD COLUMN forward_match TEXT NOT NULL DEFAULT 'all'").run();
  const cols = await columnsOf(db, "messages");
  if (!cols.has("forward_held")) await db.prepare("ALTER TABLE messages ADD COLUMN forward_held INTEGER NOT NULL DEFAULT 0").run();
  if (!cols.has("deliveries")) await db.prepare("ALTER TABLE messages ADD COLUMN deliveries TEXT NOT NULL DEFAULT '[]'").run();
}

/** Version 8: long messages are stored compressed (see storage.ts). Older rows stay as they are. */
export async function addPackedPayload(db: D1Database): Promise<void> {
  if (!(await columnsOf(db, "messages")).has("payload_gz")) await db.prepare("ALTER TABLE messages ADD COLUMN payload_gz TEXT").run();
}

/** Version 9: how each message was sent, so the dashboard can lay it out. */
export async function addMessageKind(db: D1Database): Promise<void> {
  const have = await columnsOf(db, "messages");
  for (const column of ["content_type", "event"]) if (!have.has(column)) await db.prepare(`ALTER TABLE messages ADD COLUMN ${column} TEXT`).run();
}

/**
 * Version 10: archiving, what is needed to replay a message (a few request headers and the body as sent), and a history
 * of every delivery attempt. Plain new columns and a new table: nothing existing is rewritten.
 */
export async function addDeliveryHistory(db: D1Database): Promise<void> {
  const have = await columnsOf(db, "messages");
  for (const column of ["headers TEXT", "raw_gz TEXT", "archived_at INTEGER"]) {
    if (!have.has(column.split(" ")[0])) await db.prepare(`ALTER TABLE messages ADD COLUMN ${column}`).run();
  }
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS delivery_logs (
      id               TEXT PRIMARY KEY,
      message_id       TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      target_id        TEXT,                 -- destinations.id; NULL for an email copy
      type             TEXT NOT NULL,
      name             TEXT NOT NULL,        -- as it was named then, so history survives removing the destination
      status_code      INTEGER,
      success          INTEGER NOT NULL,
      response_snippet TEXT,
      attempt_type     TEXT NOT NULL CHECK (attempt_type IN ('auto','replay')),
      created_at       INTEGER NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_delivery_logs_message ON delivery_logs(message_id, created_at DESC)"),
  ]);
}

/**
 * Version 11: each message keeps the request as it arrived (`body`, gzipped when `body_gz` is set) and everything shown or
 * relayed is worked out from it. `relay_jobs` is where each message has to go and how far that got. Messages stored before
 * this have no `body` and are still read from their old columns.
 */
export async function addStoredRequestAndRelays(db: D1Database): Promise<void> {
  const have = await columnsOf(db, "messages");
  if (!have.has("body")) await db.prepare("ALTER TABLE messages ADD COLUMN body BLOB").run();
  if (!have.has("body_gz")) await db.prepare("ALTER TABLE messages ADD COLUMN body_gz INTEGER NOT NULL DEFAULT 0").run();
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS relay_jobs (
      message_id      TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      relay_id        TEXT NOT NULL,        -- 'email', or destinations.id
      type            TEXT NOT NULL,
      name            TEXT NOT NULL,
      state           TEXT NOT NULL CHECK (state IN ('pending','sent','failed','held')),
      attempts        INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER,              -- set while an automatic try is still to come
      manual          INTEGER NOT NULL DEFAULT 0,
      error_code      TEXT,
      error           TEXT,
      base_url        TEXT NOT NULL DEFAULT '',
      updated_at      INTEGER NOT NULL,
      PRIMARY KEY (message_id, relay_id)
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_relay_jobs_due ON relay_jobs(next_attempt_at) WHERE next_attempt_at IS NOT NULL"),
  ]);
}

/**
 * Version 12: every inbox can have an owner, for an extension with accounts. '' (all of them, otherwise) means nobody.
 */
export async function addInboxOwner(db: D1Database): Promise<void> {
  if (!(await columnsOf(db, "mappings")).has("user_id")) await db.prepare("ALTER TABLE mappings ADD COLUMN user_id TEXT NOT NULL DEFAULT ''").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_mappings_user ON mappings(user_id)").run();
}

export async function addSigning(db: D1Database): Promise<void> {
  const cols = await columnsOf(db, "mappings");
  if (!cols.has("signing_scheme")) await db.prepare("ALTER TABLE mappings ADD COLUMN signing_scheme TEXT NOT NULL DEFAULT ''").run();
  if (!cols.has("signing_secret")) await db.prepare("ALTER TABLE mappings ADD COLUMN signing_secret TEXT NOT NULL DEFAULT ''").run();
}

export async function addKindAndKeyScope(db: D1Database): Promise<void> {
  if (!(await columnsOf(db, "mappings")).has("kind")) {
    await db.batch([
      db.prepare("ALTER TABLE mappings ADD COLUMN kind TEXT NOT NULL DEFAULT 'generic'"),
      db.prepare("UPDATE mappings SET kind = 'form' WHERE mode = 'browser'"),
    ]);
  }
  if (!(await columnsOf(db, "api_keys")).has("scope")) {
    await db.prepare("ALTER TABLE api_keys ADD COLUMN scope TEXT NOT NULL DEFAULT 'send'").run();
  }
}

async function currentVersion(db: D1Database, key: string): Promise<number> {
  try {
    const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
    return row ? Number(row.value) || 0 : 0;
  } catch {
    return 0; // `settings` doesn't exist yet: brand-new database
  }
}

/**
 * Version 13: large bodies can live in R2 (`body_key`) instead of the row. The trigger lists the object of every message
 * that is deleted, however it is deleted, so none is left behind.
 */
export async function addBucketStorage(db: D1Database): Promise<void> {
  const have = await columnsOf(db, "messages");
  if (!have.has("body_key")) await db.prepare("ALTER TABLE messages ADD COLUMN body_key TEXT").run();
  if (!have.has("body_size")) await db.prepare("ALTER TABLE messages ADD COLUMN body_size INTEGER").run();
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS r2_trash (key TEXT PRIMARY KEY)"),
    db.prepare("CREATE TRIGGER IF NOT EXISTS trg_messages_body_trash AFTER DELETE ON messages WHEN OLD.body_key IS NOT NULL BEGIN INSERT OR IGNORE INTO r2_trash (key) VALUES (OLD.body_key); END"),
  ]);
}

/**
 * Version 14: rules per inbox (drop, spam or archive, relay), and how each relay target is routed to. What inboxes did
 * before with a spam trap field or "only when" conditions becomes rules (legacy-rules.ts).
 */
export async function addInboxRules(db: D1Database): Promise<void> {
  const have = await columnsOf(db, "mappings");
  for (const column of ["drop_response TEXT NOT NULL DEFAULT 'accept'", "dropped_count INTEGER NOT NULL DEFAULT 0", "forward_modes TEXT NOT NULL DEFAULT '{}'"]) {
    if (!have.has(column.split(" ")[0])) await db.prepare(`ALTER TABLE mappings ADD COLUMN ${column}`).run();
  }
  if (!(await columnsOf(db, "destinations")).has("routing_mode")) await db.prepare("ALTER TABLE destinations ADD COLUMN routing_mode TEXT NOT NULL DEFAULT 'all'").run();
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS inbox_rules (
      id              TEXT PRIMARY KEY,
      inbox_id        TEXT NOT NULL REFERENCES mappings(id) ON DELETE CASCADE,
      stage           TEXT NOT NULL CHECK (stage IN ('drop','categorize','relay')),
      name            TEXT NOT NULL,
      enabled         INTEGER NOT NULL DEFAULT 1,
      priority        INTEGER NOT NULL DEFAULT 0,
      match_type      TEXT NOT NULL DEFAULT 'all',  -- 'all' (AND) | 'any' (OR)
      conditions_json TEXT NOT NULL,
      action_json     TEXT NOT NULL,
      hit_count       INTEGER NOT NULL DEFAULT 0,
      created_at      INTEGER NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_rules_inbox_stage ON inbox_rules(inbox_id, stage, priority)"),
  ]);
  await convertToRules(db);
}

/**
 * Checks became a stage of rules. SQLite can't widen the old table's list of stages, so the table is made again, without
 * one (what a stage may be is checked where rules are saved). Then each inbox's filter settings become rules.
 */
export async function addCheckStage(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare("DROP TABLE IF EXISTS inbox_rules_next"),
    db.prepare(`CREATE TABLE inbox_rules_next (
      id              TEXT PRIMARY KEY,
      inbox_id        TEXT NOT NULL REFERENCES mappings(id) ON DELETE CASCADE,
      stage           TEXT NOT NULL,                -- 'drop' | 'check' | 'categorize' | 'relay'
      name            TEXT NOT NULL,
      enabled         INTEGER NOT NULL DEFAULT 1,
      priority        INTEGER NOT NULL DEFAULT 0,
      match_type      TEXT NOT NULL DEFAULT 'all',  -- 'all' (AND) | 'any' (OR)
      conditions_json TEXT NOT NULL,
      action_json     TEXT NOT NULL,
      hit_count       INTEGER NOT NULL DEFAULT 0,
      created_at      INTEGER NOT NULL
    )`),
    db.prepare(`INSERT INTO inbox_rules_next (id, inbox_id, stage, name, enabled, priority, match_type, conditions_json, action_json, hit_count, created_at)
      SELECT id, inbox_id, stage, name, enabled, priority, match_type, conditions_json, action_json, hit_count, created_at FROM inbox_rules ORDER BY rowid`),
    db.prepare("DROP TABLE inbox_rules"),
    db.prepare("ALTER TABLE inbox_rules_next RENAME TO inbox_rules"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_rules_inbox_stage ON inbox_rules(inbox_id, stage, priority)"),
  ]);
  await filtersToRules(db);
}

/**
 * The phones that hear about new messages (push.ts), and what each wants to hear. `muted` is a JSON list of inbox ids.
 * Only a deployment of one's own uses it; an extension keeps its own list.
 */
export async function addPhoneDevices(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS phone_devices (
      token          TEXT PRIMARY KEY,
      new_messages   INTEGER NOT NULL,
      relay_failures INTEGER NOT NULL,
      previews       INTEGER NOT NULL,
      muted          TEXT NOT NULL,
      seen_at        INTEGER NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_phone_seen ON phone_devices(seen_at)"),
  ]);
}

/**
 * Version 17: indexes that let each folder of the message list, and the counts beside it, read one account's messages and
 * no one else's. Before, listing or counting walked an index shared by every account (`idx_messages_status`), so one
 * dashboard's refresh could read the whole table.
 *
 * `relay_failed` says whether any relay of a message is failing now (relayFailedSql, which reads its jobs). Triggers on
 * `relay_jobs` keep it up to date, writing only when it changes. Per-folder partial indexes hold only the rows that
 * folder lists. The rate-limit counters lose their index: they are cleared twice a day by a scan, and the index cost a
 * write on every new counter.
 */
export async function addListIndexes(db: D1Database): Promise<void> {
  if (!(await columnsOf(db, "messages")).has("relay_failed")) {
    await db.prepare("ALTER TABLE messages ADD COLUMN relay_failed INTEGER NOT NULL DEFAULT 0").run();
  }
  const failing = relayFailedSql("messages");
  const keep = (id: string) => `UPDATE messages SET relay_failed = 1 - relay_failed WHERE id = ${id} AND relay_failed IS NOT (${failing})`;
  await db.batch([
    db.prepare(`UPDATE messages SET relay_failed = 1 WHERE relay_failed = 0 AND (forward_status = 'failed' OR instr(deliveries, '"status":"failed"') > 0
      OR id IN (SELECT message_id FROM relay_jobs WHERE state = 'failed')) AND ${failing}`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS trg_relay_jobs_failed_insert AFTER INSERT ON relay_jobs BEGIN ${keep("NEW.message_id")}; END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS trg_relay_jobs_failed_update AFTER UPDATE OF state ON relay_jobs BEGIN ${keep("NEW.message_id")}; END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS trg_relay_jobs_failed_delete AFTER DELETE ON relay_jobs BEGIN ${keep("OLD.message_id")}; END`),
    db.prepare("DROP INDEX IF EXISTS idx_messages_status"),
    db.prepare("DROP INDEX IF EXISTS idx_messages_unread"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_messages_unread_inbox ON messages(mapping_id, created_at DESC) WHERE read_at IS NULL AND status = 'received' AND archived_at IS NULL"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_messages_spam ON messages(mapping_id, created_at DESC) WHERE status <> 'received'"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_messages_starred ON messages(mapping_id, created_at DESC) WHERE starred = 1"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_messages_failed ON messages(mapping_id, created_at DESC) WHERE relay_failed = 1"),
    db.prepare("DROP INDEX IF EXISTS idx_rate_counters_expires"),
  ]);
}

/**
 * Version 20: Trash. Deleting from the dashboard moves a message here first; `trashed_at` is when. It is kept 30 days
 * (maintenance.ts) or until it is deleted for good, and is in no other folder, count or relay while it is.
 */
export async function addTrash(db: D1Database): Promise<void> {
  if (!(await columnsOf(db, "messages")).has("trashed_at")) {
    await db.prepare("ALTER TABLE messages ADD COLUMN trashed_at INTEGER").run();
  }
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_messages_trash ON messages(mapping_id, created_at DESC) WHERE trashed_at IS NOT NULL").run();
}

/**
 * Versions 18 and 19 (the second also reads relay jobs, which 18 missed): Account settings now tests each sending domain and address, and an inbox may only use tested ones. What has already
 * delivered a relayed email is proof enough, so it starts out tested instead of every account having to test what works:
 * the domain an inbox sent from and the addresses it sent to, read from the messages that went out. Those addresses are also
 * written into the owner's list, so they show up with who uses them. Whatever is already recorded is kept; nothing is removed.
 * Inboxes that have sent nothing are left alone, and keep working until their forwarding is changed.
 */
export async function addSenderTests(db: D1Database): Promise<void> {
  type Sent = { owner: string; sender: string; recipient: string; at: number };
  const none = () => ({ results: [] as never[] });
  // Messages from before relay jobs recorded who they went to on the message itself.
  const recorded = await db
    .prepare(
      `SELECT m.user_id AS owner, lower(m.sender_email) AS sender, lower(j.value) AS recipient, MAX(msg.created_at) AS at
       FROM messages msg
       JOIN mappings m ON m.id = msg.mapping_id
       JOIN json_each(CASE WHEN json_valid(msg.forward_to) THEN msg.forward_to ELSE '[]' END) j
       WHERE m.forward_provider = 'cloudflare' AND m.sender_email LIKE '%@%' AND j.type = 'text'
         AND (msg.forward_status = 'sent' OR EXISTS (SELECT 1 FROM relay_jobs r WHERE r.message_id = msg.id AND r.relay_id = 'email' AND r.state = 'sent'))
       GROUP BY m.user_id, lower(m.sender_email), lower(j.value)`,
    )
    .all<Sent>()
    .catch(none);
  // Every email since then is a relay job, named for the addresses it went to ("a@x.com, b@y.com").
  const jobs = await db
    .prepare(
      `SELECT m.user_id AS owner, lower(m.sender_email) AS sender, j.name AS names, MAX(msg.created_at) AS at
       FROM relay_jobs j
       JOIN messages msg ON msg.id = j.message_id
       JOIN mappings m ON m.id = msg.mapping_id
       WHERE j.relay_id = 'email' AND j.state = 'sent' AND m.forward_provider = 'cloudflare' AND m.sender_email LIKE '%@%'
       GROUP BY m.user_id, lower(m.sender_email), j.name`,
    )
    .all<{ owner: string; sender: string; names: string; at: number }>()
    .catch(none);
  const sentAll: Sent[] = [
    ...recorded.results,
    ...jobs.results.flatMap((r) => r.names.split(",").map((n) => n.trim().toLowerCase()).filter((n) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(n)).map((recipient) => ({ owner: r.owner, sender: r.sender, recipient, at: r.at }))),
  ];
  type Outcome = { ok: true; at: number };
  const byOwner = new Map<string, { d: Record<string, Outcome>; e: Record<string, Outcome> }>();
  for (const r of sentAll) {
    const o = byOwner.get(r.owner) ?? { d: {}, e: {} };
    const domain = r.sender.slice(r.sender.lastIndexOf("@") + 1);
    o.d[domain] = { ok: true, at: Math.max(o.d[domain]?.at ?? 0, r.at) };
    o.e[r.recipient] = { ok: true, at: Math.max(o.e[r.recipient]?.at ?? 0, r.at) };
    byOwner.set(r.owner, o);
  }
  const key = (owner: string, name: string) => (owner ? `u:${owner}:${name}` : name);
  const parse = (v: string | undefined | null): Record<string, unknown> | unknown[] | null => {
    try { return v ? (JSON.parse(v) as Record<string, unknown> | unknown[]) : null; } catch { return null; }
  };
  for (const [owner, found] of byOwner) {
    const get = async (name: string) => (await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key(owner, name)).first<{ value: string }>())?.value;
    const put = (name: string, value: unknown) =>
      db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
        .bind(key(owner, name), JSON.stringify(value), Date.now()).run();
    const stored = parse(await get("sender_tests"));
    const have = stored && !Array.isArray(stored) ? (stored as { d?: Record<string, unknown>; e?: Record<string, unknown> }) : {};
    await put("sender_tests", { d: { ...found.d, ...(have.d ?? {}) }, e: { ...found.e, ...(have.e ?? {}) } });
    const list = parse(await get("sender_emails"));
    const emails = Array.isArray(list) ? (list as { email: string; added_at: number }[]) : [];
    const add = Object.keys(found.e).filter((e) => !emails.some((x) => x.email === e)).slice(0, Math.max(0, 200 - emails.length));
    if (add.length) await put("sender_emails", [...emails, ...add.map((email) => ({ email, added_at: found.e[email].at }))]);
  }
}

/** Runs every migration newer than the recorded version. Exported so tests can run it against a real SQLite. */
/**
 * Messages an account's service holds past its allowance (`held`, see Extension.allowance): Spam is now the two spam statuses by
 * name, so a held message is in no folder, and `kept_from` says when a message's retention starts if not when it arrived (the
 * service sets it when it releases one).
 */
export async function addHeldMessages(db: D1Database): Promise<void> {
  const columns = new Set((await db.prepare("PRAGMA table_info(messages)").all<{ name: string }>()).results.map((c) => c.name));
  if (!columns.has("kept_from")) await db.prepare("ALTER TABLE messages ADD COLUMN kept_from INTEGER").run();
  await db.batch([
    db.prepare("DROP INDEX IF EXISTS idx_messages_spam"),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_messages_spam ON messages(mapping_id, created_at DESC) WHERE ${SPAM}`),
  ]);
}

/**
 * Version 22: the browsers that hear about new messages (push.ts), and what each wants to hear; `muted` is a JSON list of inbox
 * ids. `user_id` is the account with an extension, '' without. Replaces the phone app's Firebase tokens, which no longer work.
 */
export async function addBrowserPush(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint       TEXT PRIMARY KEY,
      user_id        TEXT NOT NULL DEFAULT '',
      p256dh         TEXT NOT NULL,
      auth           TEXT NOT NULL,
      origin         TEXT NOT NULL,
      new_messages   INTEGER NOT NULL,
      relay_failures INTEGER NOT NULL,
      previews       INTEGER NOT NULL,
      muted          TEXT NOT NULL,
      seen_at        INTEGER NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_push_user_seen ON push_subscriptions(user_id, seen_at)"),
    db.prepare("DROP TABLE IF EXISTS phone_devices"),
  ]);
}

/**
 * Version 23: the shard map (shards.ts). Only the main database's copy is ever read or written; on a shard, and without an
 * extension, the two tables stay empty. Nothing existing is touched.
 */
export async function addShardMap(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS shard_accounts (
      account_id  TEXT PRIMARY KEY,
      shard       TEXT NOT NULL,                 -- where its requests go now: 'main' or a SHARD_* binding's name
      phase       TEXT NOT NULL DEFAULT 'home',  -- 'home', or how far a move has got (shard-move.ts)
      other_shard TEXT,                          -- while moving: where to; once switched over: where from
      phase_at    INTEGER NOT NULL,
      progress    TEXT NOT NULL DEFAULT '',      -- how far the copy or the clean-up has got (JSON)
      updated_at  INTEGER NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_shard_accounts_moving ON shard_accounts(phase_at) WHERE phase <> 'home'"),
    db.prepare("CREATE TABLE IF NOT EXISTS shard_inboxes (slug TEXT PRIMARY KEY, account_id TEXT NOT NULL)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_shard_inboxes_account ON shard_inboxes(account_id)"),
  ]);
}

/**
 * Version 24: every inbox gets a short address (address.ts), `/inbox/<short>`, beside its full one (`slug`), which is unchanged
 * and works as before. Inboxes made before this get one here, a page at a time; the step only fills empty ones, so running it
 * again (an interrupted deploy) gives no inbox a second one. On a shard (`env.MAIN_DB` is another database), the new addresses go
 * in the shard map on the main database too, as a new inbox's do, so a post to one finds its shard (shards.ts).
 */
export async function addShortAddresses(db: D1Database, env?: Env): Promise<void> {
  if (!(await columnsOf(db, "mappings")).has("short")) await db.prepare("ALTER TABLE mappings ADD COLUMN short TEXT").run();
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_mappings_short ON mappings(short)").run();
  for (;;) {
    const ids = (await db.prepare("SELECT id FROM mappings WHERE short IS NULL LIMIT 50").all<{ id: string }>()).results;
    if (!ids.length) break;
    await db.batch(ids.map((r) => db.prepare("UPDATE mappings SET short = ? WHERE id = ? AND short IS NULL").bind(newShortAddress(), r.id)));
  }
  const main = env?.MAIN_DB;
  if (!main || main === db) return;
  const rows = (await db.prepare("SELECT short, user_id FROM mappings WHERE user_id <> '' AND short IS NOT NULL").all<{ short: string; user_id: string }>()).results;
  for (let i = 0; i < rows.length; i += 200) {
    const page = rows.slice(i, i + 200).map((r) => [r.short, r.user_id]);
    await main
      .prepare("INSERT OR IGNORE INTO shard_inboxes (slug, account_id) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?1)")
      .bind(JSON.stringify(page))
      .run();
  }
}

/**
 * Version 25: one inbox for everything. `mappings.one` marks an account's inbox (at most one each); the inboxes made before stay as
 * they are and keep taking posts at their own addresses. Who may post to it is a list of sources, a post is filed under any number
 * of categories (labels), and a rule can be limited to some sources.
 */
export async function addSourcesAndCategories(db: D1Database): Promise<void> {
  const add = async (table: string, column: string) => {
    if (!(await columnsOf(db, table)).has(column.split(" ")[0])) await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column}`).run();
  };
  await add("mappings", "one INTEGER NOT NULL DEFAULT 0");
  await add("messages", "source_id TEXT");
  await add("api_keys", "source_id TEXT");
  await add("inbox_rules", "source_ids TEXT NOT NULL DEFAULT '[]'");
  await db.batch([
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_mappings_one ON mappings(user_id) WHERE one = 1"),
    db.prepare(`CREATE TABLE IF NOT EXISTS sources (
      id                TEXT PRIMARY KEY,
      inbox_id          TEXT NOT NULL REFERENCES mappings(id) ON DELETE CASCADE,
      type              TEXT NOT NULL,               -- shared/sources.ts: 'website', a signing scheme, 'key' or 'url'
      name              TEXT NOT NULL,
      enabled           INTEGER NOT NULL DEFAULT 1,
      allowed_origins   TEXT NOT NULL DEFAULT '[]',
      turnstile_secret  TEXT NOT NULL DEFAULT '',    -- sealed
      signing_secret    TEXT NOT NULL DEFAULT '',    -- sealed
      rate_limit_max    INTEGER NOT NULL,
      rate_limit_window INTEGER NOT NULL,
      daily_limit       INTEGER NOT NULL DEFAULT 0,
      last_at           INTEGER,
      created_at        INTEGER NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_sources_inbox ON sources(inbox_id, created_at)"),
    db.prepare(`CREATE TABLE IF NOT EXISTS categories (
      id         TEXT PRIMARY KEY,
      inbox_id   TEXT NOT NULL REFERENCES mappings(id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      color      TEXT NOT NULL,
      position   INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_categories_inbox ON categories(inbox_id, position)"),
    db.prepare(`CREATE TABLE IF NOT EXISTS message_categories (
      message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      at          INTEGER NOT NULL,                  -- the message's own created_at, so a category is listed newest first
      PRIMARY KEY (message_id, category_id)
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_message_categories_list ON message_categories(category_id, at DESC)"),
  ]);
}

/** Version 26: keys for AI agents (agent-keys.ts). Only the main database's copy is ever read or written. */
export async function addAgentKeys(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS agent_keys (
      id           TEXT PRIMARY KEY,
      account_id   TEXT NOT NULL DEFAULT '',
      name         TEXT NOT NULL,
      prefix       TEXT NOT NULL,
      key_hash     TEXT NOT NULL UNIQUE,
      created_at   INTEGER NOT NULL,
      last_used_at INTEGER
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_agent_keys_account ON agent_keys(account_id)"),
  ]);
}

/**
 * Version 27: the sidebar's count of unread posts in each category, and the lists that had to walk the whole inbox to fill a page.
 *
 * `message_categories.unread` says whether the message is unread and in the inbox (what a category's Unread tab lists). Triggers
 * keep it up to date, so nothing that changes a message has to know of it. A trigger's writes are counted in `meta.changes`: a
 * statement that updates `messages` and wants to know how many asks for them back (RETURNING) instead.
 */
export async function addCategoryUnread(db: D1Database): Promise<void> {
  if (!(await columnsOf(db, "message_categories")).has("unread")) {
    await db.prepare("ALTER TABLE message_categories ADD COLUMN unread INTEGER NOT NULL DEFAULT 0").run();
  }
  const unread = (m: string) => `(${m}.read_at IS NULL AND ${m}.status = 'received' AND ${m}.archived_at IS NULL AND ${m}.trashed_at IS NULL)`;
  await db.batch([
    db.prepare(`CREATE TRIGGER IF NOT EXISTS trg_messages_unread AFTER UPDATE OF read_at, status, archived_at, trashed_at ON messages WHEN ${unread("OLD")} <> ${unread("NEW")}
      BEGIN UPDATE message_categories SET unread = ${unread("NEW")} WHERE message_id = NEW.id; END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS trg_message_categories_unread AFTER INSERT ON message_categories
      BEGIN UPDATE message_categories SET unread = 1 - unread WHERE message_id = NEW.message_id AND category_id = NEW.category_id AND unread <> (SELECT ${unread("m")} FROM messages m WHERE m.id = NEW.message_id); END`),
    // Read from the unread messages, which are few, rather than from every message in a category.
    db.prepare(`UPDATE message_categories SET unread = 1 WHERE unread = 0 AND message_id IN (SELECT m.id FROM messages m WHERE ${unread("m")})`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_message_categories_unread ON message_categories(category_id, at DESC) WHERE unread = 1"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_messages_source ON messages(mapping_id, source_id, created_at DESC) WHERE source_id IS NOT NULL"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_messages_archived ON messages(mapping_id, created_at DESC) WHERE archived_at IS NOT NULL"),
  ]);
}

export async function migrate(db: D1Database, migrations = MIGRATIONS, versionKey = VERSION_KEY, env?: Env): Promise<void> {
  let version = await currentVersion(db, versionKey);
  for (const m of migrations) {
    if (m.version <= version) continue;
    await m.run(db, env);
    await db
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      )
      .bind(versionKey, String(m.version), Date.now())
      .run();
    version = m.version;
  }
}

/** Core's tables, then the extension's, which have a version number of their own and live only in the main database. */
async function migrateAll(env: Env): Promise<void> {
  await migrate(env.DB, MIGRATIONS, VERSION_KEY, env);
  const main = !env.MAIN_DB || env.MAIN_DB === env.DB;
  if (main && env.EXTENSION?.migrations) await migrate(env.DB, env.EXTENSION.migrations, "extension_schema_version");
}

/**
 * Idempotent and memoised per database binding, so only the first request in an isolate pays for the check. With `DB` pointed
 * at a shard (shards.ts), that shard gets core's tables only.
 */
export function ensureSchema(env: Env): Promise<void> {
  let p = pending.get(env.DB);
  if (!p) {
    p = migrateAll(env).catch((e) => {
      pending.delete(env.DB); // let the next request retry
      throw e;
    });
    pending.set(env.DB, p);
  }
  return p;
}
