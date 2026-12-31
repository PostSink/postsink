// Moving an account from one shard to another while it keeps working (shards.ts says what a shard is).
//
// The operator asks for a move by writing a row in the main database's shard map (phase 'requested', `other_shard` = where to).
// The every-minute cron then takes the move through these phases, doing a bounded amount of work each run, one move at a time:
//
//   requested   Nothing yet. Requests go to the old shard.
//   copying     Triggers on the old shard write down every row of the account that changes (`shard_dirty`), then the account's
//               rows are copied, table by table, parents first, a page at a time. What changes meanwhile is copied again.
//               Requests still go to the old shard.
//   sealed      Seconds. Once the copy is done, a Worker's answer from before the move can no longer be kept (ROUTE_TTL_MS), and
//               few changes are left: requests for the account wait (shards.ts, settledHome), what is left is copied, and the
//               map is switched to the new shard. If that can't finish quickly, the move goes back to copying.
//   draining    Two minutes. Requests go to the new shard. The triggers stay, so a request that started before the switch and
//               wrote to the old shard still has its change copied over.
//   cleaning    The triggers go, and the account's rows are deleted from the old shard, a page at a time. Their R2 bodies stay:
//               the new shard's rows name the same objects.
//   cancelling  (from requested or copying, by the operator) The triggers go and whatever was copied is deleted from the new
//               shard. The account stays where it was.
//
// Nothing that identifies an inbox or a message changes, so addresses, keys and links keep working throughout.

import type { Env } from "./env";
import { MAIN, MOVABLE_ID, ROUTE_TTL_MS, SEAL_STALE_MS, forgetRoute, mainDb, readyShard, shardDb, type Phase } from "./shards";

/** One table of an account's: how its rows are told apart from other accounts', and what identifies a row. */
export interface Part {
  table: string;
  key: string[];
  /** The condition that picks the account's rows; `r` names the row (a table, or NEW / OLD in a trigger), `a` the account. */
  rows: (r: string, a: string) => string;
}

const inboxesOf = (a: string) => `SELECT id FROM mappings WHERE user_id = ${a}`;
const messagesOf = (a: string) => `SELECT id FROM messages WHERE mapping_id IN (${inboxesOf(a)})`;

/** Everything core keeps for an account, parents before children (foreign keys are enforced). */
export const ACCOUNT_TABLES: Part[] = [
  { table: "mappings", key: ["id"], rows: (r, a) => `${r}.user_id = ${a}` },
  { table: "sources", key: ["id"], rows: (r, a) => `${r}.inbox_id IN (${inboxesOf(a)})` },
  { table: "categories", key: ["id"], rows: (r, a) => `${r}.inbox_id IN (${inboxesOf(a)})` },
  { table: "api_keys", key: ["id"], rows: (r, a) => `${r}.mapping_id IN (${inboxesOf(a)})` },
  { table: "destinations", key: ["id"], rows: (r, a) => `${r}.mapping_id IN (${inboxesOf(a)})` },
  { table: "inbox_rules", key: ["id"], rows: (r, a) => `${r}.inbox_id IN (${inboxesOf(a)})` },
  { table: "messages", key: ["id"], rows: (r, a) => `${r}.mapping_id IN (${inboxesOf(a)})` },
  { table: "message_categories", key: ["message_id", "category_id"], rows: (r, a) => `${r}.message_id IN (${messagesOf(a)})` },
  { table: "relay_jobs", key: ["message_id", "relay_id"], rows: (r, a) => `${r}.message_id IN (${messagesOf(a)})` },
  { table: "delivery_logs", key: ["id"], rows: (r, a) => `${r}.message_id IN (${messagesOf(a)})` },
  { table: "settings", key: ["key"], rows: (r, a) => `substr(${r}.key, 1, length('u:' || ${a} || ':')) = 'u:' || ${a} || ':'` },
  { table: "push_subscriptions", key: ["endpoint"], rows: (r, a) => `${r}.user_id = ${a}` },
];

/**
 * Core's tables that aren't moved: rate-limit counters (they run out within a day), the R2 clean-up list and the old email
 * tests (the deployment's, not an account's), the shard map's own tables, and agents' keys (looked up
 * before it is known whose they are, so they stay in the main database). Settings that aren't an account's (`u:<id>:…`)
 * stay too. A test checks every table is in one list or the other.
 */
export const LEFT_BEHIND = ["rate_counters", "r2_trash", "email_tests", "shard_accounts", "shard_inboxes", "shard_dirty", "agent_keys", "sqlite_sequence"];

/** How long requests that started before a switch-over have to finish writing to the old shard. */
export const DRAIN_MS = 2 * 60_000;
/** A switch-over starts only once this few changes are waiting to be copied, so requests wait seconds at most. */
const SEAL_AT = 200;
/** The most a switch-over spends copying what is left before it gives up and goes back to copying. */
const SEAL_BUDGET_MS = 8_000;
/** Rows a cron run moves when the extension doesn't say: each is a query, and Workers Paid allows 1,000 a run. */
const ROWS_PER_RUN = 200;
const PAGE = 50;

interface MoveRow { account_id: string; shard: string; phase: Phase; other_shard: string | null; phase_at: number; progress: string }
interface Progress { t?: number; after?: unknown[] | null; triggers?: "off" }

const keyOf = (part: Part, r: string) => (part.key.length === 1 ? `${r}.${part.key[0]}` : `json_array(${part.key.map((k) => `${r}.${k}`).join(", ")})`);
const keyText = (part: Part, row: Record<string, unknown>) => (part.key.length === 1 ? String(row[part.key[0]]) : JSON.stringify(part.key.map((k) => row[k])));
/** D1 hands a BLOB back as an array of numbers; it is bound as bytes. */
const bindable = (v: unknown) => (Array.isArray(v) ? new Uint8Array(v as number[]) : v instanceof ArrayBuffer ? new Uint8Array(v) : v);

function upsert(db: D1Database, part: Part, row: Record<string, unknown>): D1PreparedStatement {
  const cols = Object.keys(row);
  const rest = cols.filter((c) => !part.key.includes(c));
  const set = rest.length ? `UPDATE SET ${rest.map((c) => `${c} = excluded.${c}`).join(", ")}` : "NOTHING";
  return db
    .prepare(`INSERT INTO ${part.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")}) ON CONFLICT(${part.key.join(", ")}) DO ${set}`)
    .bind(...cols.map((c) => bindable(row[c])));
}

/** The account's rows of one table whose keys are listed (as `keyText` writes them). */
const byKeys = (part: Part) => `${keyOf(part, part.table)} IN (SELECT value FROM json_each(?1))`;
const keysParam = (part: Part, keys: string[]) => JSON.stringify(part.key.length === 1 ? keys : keys.map((k) => JSON.parse(k)));

// ---- writing down what changes on the old shard -------------------------------------------------------------------

const EVENTS = [["insert", "INSERT", "NEW"], ["update", "UPDATE", "NEW"], ["delete", "DELETE", "OLD"]] as const;
const triggerName = (part: Part, event: string) => `shard_move_${part.table}_${event}`;

async function dropCapture(db: D1Database): Promise<void> {
  await db.batch(ACCOUNT_TABLES.flatMap((p) => EVENTS.map(([e]) => db.prepare(`DROP TRIGGER IF EXISTS ${triggerName(p, e)}`))));
}

async function startCapture(db: D1Database, accountId: string): Promise<void> {
  if (!MOVABLE_ID.test(accountId)) throw new Error("This account id can't be moved.");
  const a = `'${accountId}'`;
  await dropCapture(db);
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS shard_dirty (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, k TEXT NOT NULL, UNIQUE (tbl, k))"),
    db.prepare("DELETE FROM shard_dirty"),
    ...ACCOUNT_TABLES.flatMap((p) =>
      EVENTS.map(([e, on, r]) =>
        db.prepare(
          `CREATE TRIGGER ${triggerName(p, e)} AFTER ${on} ON ${p.table} WHEN ${p.rows(r, a)}
           BEGIN INSERT OR REPLACE INTO shard_dirty (tbl, k) VALUES ('${p.table}', ${keyOf(p, r)}); END`,
        ),
      ),
    ),
  ]);
}

/**
 * Copies what has changed on the old shard since it was last copied, parents' tables first; a table is only started once the
 * tables before it have nothing waiting. A row that is gone from the old shard is deleted from the new one. Each entry is
 * crossed off by its sequence number, so a row that changes again meanwhile stays on the list. While the first copy is still going,
 * only tables it has finished are looked at (`upto`): the others' rows are read as they are when it gets to them. Returns the
 * entries done and whether any are left.
 */
async function copyChanges(from: D1Database, to: D1Database, budget: number, upto = ACCOUNT_TABLES.length): Promise<{ done: number; left: boolean }> {
  let done = 0;
  for (const part of ACCOUNT_TABLES.slice(0, upto)) {
    for (;;) {
      const take = Math.min(PAGE, budget - done);
      if (take <= 0) return { done, left: true };
      const entries = (await from.prepare("SELECT seq, k FROM shard_dirty WHERE tbl = ? ORDER BY seq LIMIT ?").bind(part.table, take).all<{ seq: number; k: string }>()).results;
      if (!entries.length) break;
      const keys = entries.map((e) => e.k);
      const rows = (await from.prepare(`SELECT * FROM ${part.table} WHERE ${byKeys(part)}`).bind(keysParam(part, keys)).all<Record<string, unknown>>()).results;
      const found = new Set(rows.map((r) => keyText(part, r)));
      const gone = keys.filter((k) => !found.has(k));
      await to.batch([
        ...rows.map((r) => upsert(to, part, r)),
        ...(gone.length ? [to.prepare(`DELETE FROM ${part.table} WHERE ${byKeys(part)}`).bind(keysParam(part, gone))] : []),
      ]);
      await from.prepare("DELETE FROM shard_dirty WHERE seq IN (SELECT value FROM json_each(?))").bind(JSON.stringify(entries.map((e) => e.seq))).run();
      done += entries.length;
      if (entries.length < take) break;
    }
  }
  return { done, left: false };
}

const waiting = async (db: D1Database) => (await db.prepare("SELECT COUNT(*) AS n FROM shard_dirty").first<{ n: number }>())?.n ?? 0;

// ---- copying and deleting an account's rows -------------------------------------------------------------------------

/** One page of the account's rows of one table, in key order after `after`. */
async function page(db: D1Database, part: Part, accountId: string, after: unknown[] | null | undefined, limit: number) {
  const cond = part.rows(part.table, "?1");
  const later = !after ? "" : part.key.length === 1 ? ` AND ${part.key[0]} > ?2` : ` AND (${part.key.join(", ")}) > (${part.key.map((_, i) => `?${i + 2}`).join(", ")})`;
  return (
    await db.prepare(`SELECT * FROM ${part.table} WHERE ${cond}${later} ORDER BY ${part.key.join(", ")} LIMIT ${limit}`)
      .bind(accountId, ...(after ?? []))
      .all<Record<string, unknown>>()
  ).results;
}

/** Copies the next pages of the account's rows. True once every table is done. */
async function copyRows(from: D1Database, to: D1Database, accountId: string, p: Progress, budget: number): Promise<boolean> {
  let used = 0;
  while ((p.t ?? 0) < ACCOUNT_TABLES.length) {
    const part = ACCOUNT_TABLES[p.t ?? 0];
    const take = Math.min(PAGE, budget - used);
    if (take <= 0) return false;
    const rows = await page(from, part, accountId, p.after, take);
    if (rows.length) await to.batch(rows.map((r) => upsert(to, part, r)));
    used += rows.length;
    if (rows.length < take) {
      p.t = (p.t ?? 0) + 1;
      p.after = null;
    } else p.after = part.key.map((k) => rows[rows.length - 1][k]);
  }
  return true;
}

/**
 * Deletes the next pages of the account's rows from a shard it no longer lives on (or never got to). Messages go first, with
 * their R2 objects taken back off the clean-up list in the same write: the shard the account lives on names the same objects.
 * True once nothing of the account's is left.
 */
async function deleteRows(db: D1Database, accountId: string, budget: number): Promise<boolean> {
  let used = 0;
  for (;;) {
    const take = Math.min(PAGE, budget - used);
    if (take <= 0) return false;
    const msgs = (await db.prepare(`SELECT id, body_key FROM messages WHERE mapping_id IN (${inboxesOf("?1")}) LIMIT ${take}`).bind(accountId).all<{ id: string; body_key: string | null }>()).results;
    if (!msgs.length) break;
    const keys = msgs.map((m) => m.body_key).filter((k): k is string => !!k);
    await db.batch([
      db.prepare("DELETE FROM messages WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(msgs.map((m) => m.id))),
      db.prepare("DELETE FROM r2_trash WHERE key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(keys)),
    ]);
    used += msgs.length;
  }
  for (const part of [...ACCOUNT_TABLES].reverse()) {
    if (part.table === "messages") continue;
    for (;;) {
      const take = Math.min(PAGE * 4, budget - used);
      if (take <= 0) return false;
      const res = await db.prepare(`DELETE FROM ${part.table} WHERE rowid IN (SELECT rowid FROM ${part.table} WHERE ${part.rows(part.table, "?1")} LIMIT ${take})`).bind(accountId).run();
      // Only rows deleted count against the run: a table with none left costs one cheap query, so every run gets to the end.
      used += res.meta.changes ?? 0;
      if ((res.meta.changes ?? 0) < take) break;
    }
  }
  return true;
}

/** Puts every address of the account's inboxes in the map, so posts find it whichever shard it is on. */
async function listAddresses(env: Env, from: D1Database, accountId: string): Promise<void> {
  const rows = (await from.prepare("SELECT slug, short FROM mappings WHERE user_id = ?").bind(accountId).all<{ slug: string; short: string | null }>()).results;
  // Both of each inbox's addresses: the long one and the short one (address.ts).
  const slugs = rows.flatMap((r) => (r.short ? [r.slug, r.short] : [r.slug]));
  for (let i = 0; i < slugs.length; i += 500) {
    await mainDb(env).prepare("INSERT OR IGNORE INTO shard_inboxes (slug, account_id) SELECT value, ?2 FROM json_each(?1)").bind(JSON.stringify(slugs.slice(i, i + 500)), accountId).run();
  }
}

// ---- the steps --------------------------------------------------------------------------------------------------------

async function setPhase(env: Env, accountId: string, from: Phase, to: Partial<MoveRow> & { phase: Phase }): Promise<boolean> {
  const now = Date.now();
  const res = await mainDb(env)
    .prepare("UPDATE shard_accounts SET shard = COALESCE(?3, shard), phase = ?4, other_shard = ?5, phase_at = ?6, progress = ?7, updated_at = ?6 WHERE account_id = ?1 AND phase = ?2")
    .bind(accountId, from, to.shard ?? null, to.phase, to.other_shard ?? null, to.phase_at ?? now, to.progress ?? "")
    .run();
  forgetRoute(env, accountId);
  return (res.meta.changes ?? 0) > 0;
}

/** A move that is over: back to an ordinary row, or no row at all for an account on main. */
async function settle(env: Env, row: MoveRow, from: Phase): Promise<void> {
  await setPhase(env, row.account_id, from, { phase: "home", other_shard: null });
  await mainDb(env).prepare("DELETE FROM shard_accounts WHERE account_id = ? AND phase = 'home' AND shard = ?").bind(row.account_id, MAIN).run();
  forgetRoute(env, row.account_id);
}

const parse = (s: string): Progress => {
  try { return s ? (JSON.parse(s) as Progress) : {}; } catch { return {}; }
};

/** Takes the move in progress one step further, or starts the oldest one asked for. Does nothing with no move. */
export async function advanceMoves(env: Env, budget = env.EXTENSION?.moveRowsPerRun ?? ROWS_PER_RUN, now = Date.now()): Promise<void> {
  if (!env.EXTENSION) return;
  const main = mainDb(env);
  const rows = (await main.prepare("SELECT account_id, shard, phase, other_shard, phase_at, progress FROM shard_accounts WHERE phase <> 'home' ORDER BY phase = 'requested', phase_at LIMIT 1").all<MoveRow>().catch(() => ({ results: [] as MoveRow[] }))).results;
  const row = rows[0];
  if (!row) return;
  const p = parse(row.progress);
  const source = row.phase === "draining" || row.phase === "cleaning" ? row.other_shard : row.shard;
  const target = row.phase === "draining" || row.phase === "cleaning" ? row.shard : row.other_shard;
  const from = source ? shardDb(env, source) : null;
  const to = target ? shardDb(env, target) : null;

  if (row.phase === "requested") {
    if (!from || !to || source === target || !MOVABLE_ID.test(row.account_id)) {
      console.error(`shard move for ${row.account_id} refused: ${!to ? `no binding for ${target}` : source === target ? "already there" : !from ? `no binding for ${source}` : "account id can't be moved"}`);
      return settle(env, row, "requested");
    }
    await readyShard(env, target!);
    await startCapture(from, row.account_id);
    await listAddresses(env, from, row.account_id);
    await setPhase(env, row.account_id, "requested", { phase: "copying", other_shard: target, progress: JSON.stringify({ t: 0, after: null }) });
    return;
  }
  if (!from || !to) {
    console.error(`shard move for ${row.account_id} is stuck: no binding for ${!from ? source : target}. Put it back in wrangler.jsonc.`);
    return;
  }

  switch (row.phase) {
    case "copying": {
      // What changed first (so a parent copied late is there before its children), then more of the account's rows.
      const changed = await copyChanges(from, to, Math.ceil(budget / 2), p.t ?? 0);
      const copied = await copyRows(from, to, row.account_id, p, budget - changed.done);
      await main.prepare("UPDATE shard_accounts SET progress = ?, updated_at = ? WHERE account_id = ? AND phase = 'copying'").bind(JSON.stringify(p), now, row.account_id).run();
      if (!copied || now - row.phase_at < ROUTE_TTL_MS + 5_000 || (await waiting(from)) > SEAL_AT) return;
      // The switch-over: requests for this account wait (shards.ts) while what is left is copied.
      if (!(await setPhase(env, row.account_id, "copying", { phase: "sealed", other_shard: target, progress: JSON.stringify(p) }))) return;
      const until = Date.now() + SEAL_BUDGET_MS;
      let left = true;
      while (left && Date.now() < until) left = (await copyChanges(from, to, 1000)).left || (await waiting(from)) > 0;
      if (left) {
        // Too much is still changing: requests go back to the old shard, and the next run tries again.
        await setPhase(env, row.account_id, "sealed", { phase: "copying", other_shard: target, phase_at: row.phase_at, progress: JSON.stringify(p) });
        return;
      }
      await setPhase(env, row.account_id, "sealed", { phase: "draining", shard: target!, other_shard: source, progress: "" });
      return;
    }
    case "sealed":
      // A switch-over that was cut short (the run that started it died): requests stop waiting for it after SEAL_STALE_MS, and
      // the move goes back to copying.
      if (now - row.phase_at > SEAL_STALE_MS) await setPhase(env, row.account_id, "sealed", { phase: "copying", other_shard: target, phase_at: 0, progress: JSON.stringify(p) });
      return;
    case "draining": {
      if (p.triggers !== "off" && now - row.phase_at >= DRAIN_MS) {
        await dropCapture(from);
        p.triggers = "off";
        await main.prepare("UPDATE shard_accounts SET progress = ?, updated_at = ? WHERE account_id = ? AND phase = 'draining'").bind(JSON.stringify(p), now, row.account_id).run();
      }
      const { left } = await copyChanges(from, to, budget);
      if (p.triggers === "off" && !left) {
        await from.prepare("DROP TABLE IF EXISTS shard_dirty").run();
        await setPhase(env, row.account_id, "draining", { phase: "cleaning", other_shard: source, progress: "" });
      }
      return;
    }
    case "cleaning":
      if (await deleteRows(from, row.account_id, budget)) await settle(env, row, "cleaning");
      return;
    case "cancelling":
      // Requests never left the old shard. What was copied goes from the new one.
      await dropCapture(from);
      await from.prepare("DROP TABLE IF EXISTS shard_dirty").run();
      if (await deleteRows(to, row.account_id, budget)) await settle(env, row, "cancelling");
      return;
  }
}

/** Asks for an account to be moved (the cron starts it). The operator's script writes the same row (postsink-cloud). */
export async function requestMove(env: Env, accountId: string, to: string): Promise<void> {
  const now = Date.now();
  await mainDb(env)
    .prepare(
      `INSERT INTO shard_accounts (account_id, shard, phase, other_shard, phase_at, progress, updated_at) VALUES (?1, 'main', 'requested', ?2, ?3, '', ?3)
       ON CONFLICT(account_id) DO UPDATE SET phase = 'requested', other_shard = ?2, phase_at = ?3, progress = '', updated_at = ?3 WHERE phase = 'home'`,
    )
    .bind(accountId, to, now)
    .run();
  forgetRoute(env, accountId);
}

/** Stops a move that hasn't been switched over yet. */
export async function cancelMove(env: Env, accountId: string): Promise<boolean> {
  const res = await mainDb(env)
    .prepare("UPDATE shard_accounts SET phase = 'cancelling', updated_at = ? WHERE account_id = ? AND phase IN ('requested', 'copying')")
    .bind(Date.now(), accountId)
    .run();
  forgetRoute(env, accountId);
  return (res.meta.changes ?? 0) > 0;
}
