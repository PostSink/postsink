// Sharding: with an extension (accounts), each account's data can live on one of several D1 databases.
//
// - The main database is the `DB` binding. It holds the extension's own tables, instance-wide settings and the shard map, and
//   it is also the first shard, named "main".
// - Every other shard is a D1 binding named `SHARD_<NAME>` (wrangler.jsonc). They are found by name, so adding one is a config
//   change and a deploy, never a code change. A shard gets core's tables the first time it is used.
// - The shard key is the account. Everything core keeps for an account (inboxes, messages, relays, rules, keys, its settings)
//   lives together on one shard, so no query ever spans two databases. `accountEnv` hands out an env whose `DB` is the
//   account's shard and whose `MAIN_DB` is the main database.
// - `shard_accounts` (main) says where an account lives when that isn't main, and how far a move has got (shard-move.ts).
//   No row: main. `shard_inboxes` (main) says whose an inbox address is, for a post that arrives with nothing but the
//   address. No row: an inbox on main.
// - New accounts go to the open shard with the fewest accounts (`placeAccount`). With shards bound, the main database takes
//   none, so it can hold only what is global: the hosted service runs a global database and two shards from the start.
// - With no `SHARD_*` binding nothing here reads anything: every account is on main. That is how PostSink runs without an
//   extension, always.

import type { Env } from "./env";
import { scopedEnv } from "./tenant";
import { ensureSchema } from "./schema";

export const MAIN = "main";
/** What an extra shard's binding is called. Its name in the shard map is the binding's name. */
export const SHARD_BINDING = /^SHARD_[A-Z0-9_]{1,40}$/;
/** What an account id may look like to be moved: it is written into SQL on the old shard while it moves (shard-move.ts). */
export const MOVABLE_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;

/** Where an account is, and what a move is doing to it (shard-move.ts says what each phase means). */
export type Phase = "home" | "requested" | "copying" | "sealed" | "draining" | "cleaning" | "cancelling";
export interface Home {
  /** The shard its requests go to now. */
  shard: string;
  phase: Phase;
  /** While copying or sealed: where it is going. While draining or cleaning: where it came from. */
  other: string | null;
  phaseAt: number;
}

/** A shard named in the map that this Worker has no binding for. */
export class ShardMissingError extends Error {
  constructor(name: string) { super(`No D1 binding for shard ${name}. Put its binding back in wrangler.jsonc.`); this.name = "ShardMissingError"; }
}
/** An account that is being switched to another shard took longer than a request should wait. */
export class ShardBusyError extends Error {
  constructor() { super("This account's data is being moved. Try again in a few seconds."); this.name = "ShardBusyError"; }
}

const isD1 = (v: unknown): v is D1Database => !!v && typeof (v as D1Database).prepare === "function" && typeof (v as D1Database).batch === "function";

/** The main database, whatever `DB` points at now. */
export const mainDb = (env: Env): D1Database => env.MAIN_DB ?? env.DB;

/** The extra shards bound to this Worker, by name. None without an extension: one owner never shards. */
export function extraShards(env: Env): string[] {
  if (!env.EXTENSION) return [];
  return Object.keys(env).filter((k) => SHARD_BINDING.test(k) && isD1((env as unknown as Record<string, unknown>)[k])).sort();
}

/** Every shard: main first. */
export const shardNames = (env: Env): string[] => [MAIN, ...extraShards(env)];

/** Whether there is more than one shard, so that the map has to be read. */
export const isSharded = (env: Env): boolean => extraShards(env).length > 0;

/** The database of a shard, or null when this Worker has no binding for it. */
export function shardDb(env: Env, name: string): D1Database | null {
  if (name === MAIN) return mainDb(env);
  const v = SHARD_BINDING.test(name) ? (env as unknown as Record<string, unknown>)[name] : undefined;
  return isD1(v) ? v : null;
}

/** `env` with `DB` pointed at a shard: for work that runs on one shard for nobody in particular (the cron). */
export function shardEnv(env: Env, name: string): Env {
  const db = shardDb(env, name);
  if (!db) throw new ShardMissingError(name);
  return { ...env, DB: db, MAIN_DB: mainDb(env), SHARD: name };
}

/** The same, ready to use: the shard has core's tables (the main database has the extension's too, ensureSchema). */
export async function readyShard(env: Env, name: string): Promise<Env> {
  const on = shardEnv(env, name);
  await ensureSchema(on);
  return on;
}

/** Runs `fn` on every shard in turn; one shard failing doesn't stop the others. */
export async function eachShard(env: Env, fn: (shard: Env) => Promise<unknown>): Promise<void> {
  for (const name of shardNames(env)) {
    try {
      await fn(await readyShard(env, name));
    } catch (e) {
      console.error(`shard ${name}:`, e);
    }
  }
}

// ---- where an account lives -----------------------------------------------------------------------------------------

/** How long a Worker keeps an answer about where an account lives. A move waits longer than this before it switches over. */
export const ROUTE_TTL_MS = 30_000;
/** Phases in which the shard an account's requests go to can't change, so the answer may be kept. */
const STEADY: ReadonlySet<Phase> = new Set(["home", "draining", "cleaning"]);
const routesByDb = new WeakMap<object, Map<string, { shard: string; until: number }>>();
const ROUTES_KEPT = 10_000;

function routes(env: Env) {
  const db = mainDb(env);
  let m = routesByDb.get(db);
  if (!m) routesByDb.set(db, (m = new Map()));
  return m;
}

/** Forgets what this Worker knew about where an account lives (after placing or moving it here). */
export const forgetRoute = (env: Env, accountId: string): void => void routes(env).delete(accountId);

const AT_HOME: Home = { shard: MAIN, phase: "home", other: null, phaseAt: 0 };

/** Where an account lives. One read of the main database at most, and none with one shard. */
export async function homeOf(env: Env, accountId: string, fresh = false): Promise<Home> {
  if (!isSharded(env)) return AT_HOME;
  const kept = routes(env).get(accountId);
  if (!fresh && kept && kept.until > Date.now()) return { ...AT_HOME, shard: kept.shard };
  const row = await mainDb(env)
    .prepare("SELECT shard, phase, other_shard, phase_at FROM shard_accounts WHERE account_id = ?")
    .bind(accountId)
    .first<{ shard: string; phase: Phase; other_shard: string | null; phase_at: number }>();
  const home: Home = row ? { shard: row.shard, phase: row.phase, other: row.other_shard, phaseAt: row.phase_at } : AT_HOME;
  if (STEADY.has(home.phase)) {
    const m = routes(env);
    if (m.size >= ROUTES_KEPT) m.clear();
    m.set(accountId, { shard: home.shard, until: Date.now() + ROUTE_TTL_MS });
  } else routes(env).delete(accountId);
  return home;
}

/** The longest a request waits for an account that is being switched to another shard. */
export const SEAL_WAIT_MS = 15_000;
/** A switch-over that hasn't finished in this long was cut short (shard-move.ts undoes it); requests stop waiting for it. */
export const SEAL_STALE_MS = 30_000;
const POLL_MS = 250;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where an account's requests go now: waits out a switch-over (a few seconds), then gives up with ShardBusyError. */
export async function settledHome(env: Env, accountId: string): Promise<Home> {
  let home = await homeOf(env, accountId);
  const until = Date.now() + SEAL_WAIT_MS;
  while (home.phase === "sealed" && Date.now() - home.phaseAt < SEAL_STALE_MS) {
    if (Date.now() >= until) throw new ShardBusyError();
    await sleep(POLL_MS);
    home = await homeOf(env, accountId, true);
  }
  return home;
}

/**
 * The env to work with on behalf of an account: its id, none of the operator's credentials (scopedEnv), and its shard as
 * `DB`. Without an extension, `env` itself.
 */
export async function accountEnv(env: Env, accountId: string): Promise<Env> {
  if (!env.EXTENSION) return env;
  const scoped = scopedEnv(env, accountId);
  if (!isSharded(env)) return scoped;
  const home = await settledHome(env, accountId);
  const db = shardDb(env, home.shard);
  if (!db) throw new ShardMissingError(home.shard);
  const on: Env = { ...scoped, DB: db, MAIN_DB: mainDb(env), SHARD: home.shard };
  if (home.shard !== MAIN) await ensureSchema(on);
  return on;
}

/** The database an account's data is on now (waiting out a switch-over, as accountEnv does). */
export const accountDb = async (env: Env, accountId: string): Promise<D1Database> => (await accountEnv(env, accountId)).DB;

/**
 * Accounts grouped by the shard each lives on now, for work that goes over many accounts at once (one read of the map, none with
 * one shard). An account in the middle of a move is listed where its requests go.
 */
export async function accountsByShard(env: Env, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!isSharded(env)) {
    if (ids.length) out.set(MAIN, ids);
    return out;
  }
  const rows = (await mainDb(env).prepare("SELECT account_id, shard FROM shard_accounts").all<{ account_id: string; shard: string }>()).results;
  const placed = new Map(rows.map((r) => [r.account_id, r.shard]));
  for (const id of ids) {
    const name = placed.get(id) ?? MAIN;
    const list = out.get(name);
    if (list) list.push(id);
    else out.set(name, [id]);
  }
  return out;
}

/** The env to work with on behalf of whoever owns an inbox. */
export const envFor = (env: Env, ownerId: string): Promise<Env> => accountEnv(env, ownerId);

// ---- new accounts ---------------------------------------------------------------------------------------------------

const OPEN_KEY = "shard_open";

/**
 * The shards new accounts go to: those named in the `shard_open` setting in the main database (a comma-separated list), or with
 * none set, every extra shard bound to this Worker. So with shards, the main database takes no new account unless it is named.
 * A full shard is closed by leaving it out of the list. Names this Worker has no binding for are skipped.
 */
export async function openShards(env: Env): Promise<string[]> {
  const extra = extraShards(env);
  if (!extra.length) return [MAIN];
  const row = await mainDb(env).prepare("SELECT value FROM settings WHERE key = ?").bind(OPEN_KEY).first<{ value: string }>();
  const named = (row?.value ?? "").split(",").map((s) => s.trim()).filter((s) => s && shardDb(env, s));
  if (row && !named.length) console.error("shard_open names no shard this Worker has; new accounts go to every shard");
  return named.length ? [...new Set(named)] : extra;
}

/**
 * Puts a new account on the open shard holding the fewest accounts. The extension calls this when it makes an account, before
 * anything of the account's is written. Does nothing for an account already placed, nor without shards (everyone is on main).
 */
export async function placeAccount(env: Env, accountId: string): Promise<string> {
  const open = await openShards(env);
  if (open.length === 1 && open[0] === MAIN) return MAIN;
  const counts = new Map((await mainDb(env).prepare("SELECT shard, COUNT(*) AS n FROM shard_accounts GROUP BY shard").all<{ shard: string; n: number }>()).results.map((r) => [r.shard, r.n]));
  const pick = open.reduce((best, s) => ((counts.get(s) ?? 0) < (counts.get(best) ?? 0) ? s : best), open[0]);
  if (pick === MAIN) return (await homeOf(env, accountId, true)).shard;
  const now = Date.now();
  await mainDb(env)
    .prepare("INSERT OR IGNORE INTO shard_accounts (account_id, shard, phase, phase_at, progress, updated_at) VALUES (?, ?, 'home', ?, '', ?)")
    .bind(accountId, pick, now, now)
    .run();
  forgetRoute(env, accountId);
  return (await homeOf(env, accountId, true)).shard;
}

// ---- whose an inbox address is --------------------------------------------------------------------------------------

/** Addresses this Worker has looked up: an address always stays with its account, so a found one is kept a while. */
const ownersByDb = new WeakMap<object, Map<string, { account: string; until: number }>>();
const OWNER_KEEP_MS = 5 * 60_000;

/** The account an inbox address belongs to, when the map says (an inbox made since there were shards); null otherwise. */
export async function ownerOfAddress(env: Env, slug: string): Promise<string | null> {
  if (!isSharded(env)) return null;
  const db = mainDb(env);
  let m = ownersByDb.get(db);
  if (!m) ownersByDb.set(db, (m = new Map()));
  const kept = m.get(slug);
  if (kept && kept.until > Date.now()) return kept.account;
  const row = await db.prepare("SELECT account_id FROM shard_inboxes WHERE slug = ?").bind(slug).first<{ account_id: string }>();
  if (!row) return null;
  if (m.size >= ROUTES_KEPT) m.clear();
  m.set(slug, { account: row.account_id, until: Date.now() + OWNER_KEEP_MS });
  return row.account_id;
}

/** Records whose a new inbox address is. Only with shards, and only for an account's inbox. */
export async function claimAddress(env: Env, slug: string): Promise<void> {
  if (env.TENANT === undefined || !isSharded(env)) return;
  await mainDb(env).prepare("INSERT OR REPLACE INTO shard_inboxes (slug, account_id) VALUES (?, ?)").bind(slug, env.TENANT).run();
}

/**
 * Takes a new short address in the map, only if no inbox has it yet: shards each keep their own index, so the map is the one
 * place that sees them all. False if it was taken (then try another). Without shards, or for no account, there is nothing to take.
 */
export async function claimNewAddress(env: Env, address: string): Promise<boolean> {
  if (env.TENANT === undefined || !isSharded(env)) return true;
  const res = await mainDb(env).prepare("INSERT OR IGNORE INTO shard_inboxes (slug, account_id) VALUES (?, ?)").bind(address, env.TENANT).run();
  return (res.meta.changes ?? 0) > 0;
}

/** Forgets a deleted inbox's address. */
export async function releaseAddress(env: Env, slug: string): Promise<void> {
  if (env.TENANT === undefined || !isSharded(env)) return;
  await mainDb(env).prepare("DELETE FROM shard_inboxes WHERE slug = ? AND account_id = ?").bind(slug, env.TENANT).run();
  ownersByDb.get(mainDb(env))?.delete(slug);
}
