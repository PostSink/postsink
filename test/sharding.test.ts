// Accounts on several shards (shards.ts), and moving one between them while it keeps working (shard-move.ts).

import { getCookie, deleteCookie } from "hono/cookie";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../worker/app";
import { migrate } from "../worker/schema";
import { sweepRelays } from "../worker/sweep";
import { takeRetries } from "../worker/relay-queue";
import { emptyTrash } from "../worker/bodies";
import { hashVisitor } from "../worker/crypto";
import { accountEnv, eachShard, forgetRoute, homeOf, isSharded, placeAccount, readyShard, shardNames } from "../worker/shards";
import { ACCOUNT_TABLES, LEFT_BEHIND, advanceMoves, cancelMove, requestMove } from "../worker/shard-move";
import type { Env } from "../worker/env";
import type { Extension } from "../worker/extension";
import { sqliteD1 } from "./helpers/d1";
import { fakeR2, bigText } from "./helpers/r2";
import { client, expectNoReach, inboxFor, internet, twoAccounts, type Someone } from "./helpers/accounts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const standIn = (): Extension => ({
  account: async (c) => {
    const id = getCookie(c, "who");
    return id ? { id, email: `${id}@example.com`, name: id } : null;
  },
  signOut: (c) => void deleteCookie(c, "who"),
  limits: async () => ({ inboxes: 10, messageBytes: 512 * 1024, usage: { name: "test", inboxes_limit: 10, messages_limit: 1000, messages_used: 0, retention_limit_days: 30 } }),
  allowance: async () => true,
  purge: async () => {},
  bucket: { from: 16 * 1024, key: (u, i, m) => `tenants/${u}/${i}/${m}` },
  retriesPerRun: 30,
});

type Raw = ReturnType<typeof sqliteD1>["raw"];

/** A deployment with accounts and the shards named (none: one database, as at launch). */
async function world(shards: string[] = []) {
  const net = internet();
  const main = sqliteD1();
  await migrate(main.d1);
  const extra: Record<string, ReturnType<typeof sqliteD1>> = {};
  for (const name of shards) extra[name] = sqliteD1();
  const r2 = fakeR2();
  const extension = standIn();
  const env = { DB: main.d1, EXTENSION: extension, BUCKET: r2.bucket, EMAIL: { send: async () => ({ messageId: "x" }) }, ...Object.fromEntries(Object.entries(extra).map(([n, d]) => [n, d.d1])) } as unknown as Env;
  const app = createApp(extension);
  const { request, as, send } = client(app, env);
  const user = (id: string): Someone => ({ id, cookie: `who=${id}`, api: as(`who=${id}`) });
  const raws: Record<string, Raw> = { main: main.raw, ...Object.fromEntries(Object.entries(extra).map(([n, d]) => [n, d.raw])) };
  return { env, app, net, r2, request, send, user, raws, raw: main.raw };
}

/** Everything of one account's on one shard, in a fixed order. */
function snapshot(raw: Raw, accountId: string): string {
  return JSON.stringify(ACCOUNT_TABLES.map((p) => {
    try {
      return raw.prepare(`SELECT * FROM ${p.table} WHERE ${p.rows(p.table, "?1")} ORDER BY ${p.key.join(", ")}`).all(accountId as never);
    } catch {
      return "no table";
    }
  }));
}

const count = (raw: Raw, sql: string, ...args: unknown[]) => (raw.prepare(sql).get(...(args as never[])) as { n: number }).n;
const theirMessages = (raw: Raw, accountId: string) => {
  try {
    return count(raw, "SELECT COUNT(*) AS n FROM messages WHERE mapping_id IN (SELECT id FROM mappings WHERE user_id = ?)", accountId);
  } catch {
    return 0;
  }
};

async function post(w: Awaited<ReturnType<typeof world>>, inbox: { slug: string; key: string }, body: unknown): Promise<string> {
  const r = await w.send(inbox.slug, inbox.key, body);
  expect(r.status, await r.clone().text()).toBeLessThan(300);
  return ((await r.json()) as { id: string }).id;
}

describe("one shard, as at launch", () => {
  it("never reads the shard map: every account is on the one database", async () => {
    const w = await world();
    const seen: string[] = [];
    const prepare = w.env.DB.prepare.bind(w.env.DB);
    (w.env.DB as { prepare: (sql: string) => D1PreparedStatement }).prepare = (sql: string) => (seen.push(sql), prepare(sql));
    const alice = w.user("alice");
    const inbox = await inboxFor(alice);
    await post(w, inbox, { note: "hello" });
    expect((await alice.api("/messages?folder=all")).body.messages).toHaveLength(1);
    await eachShard(w.env, sweepRelays);
    expect(isSharded(w.env)).toBe(false);
    expect(shardNames(w.env)).toEqual(["main"]);
    expect(seen.filter((s) => /shard_/.test(s))).toEqual([]);
    expect(await placeAccount(w.env, "bob")).toBe("main");
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM shard_accounts")).toBe(0);
  });

  it("leaves one owner's PostSink alone: no extension, no shards, even with a binding named like one", async () => {
    const { d1 } = sqliteD1();
    const env = { DB: d1, SHARD_X: sqliteD1().d1 } as unknown as Env;
    expect(shardNames(env)).toEqual(["main"]);
    expect(await accountEnv(env, "anyone")).toBe(env);
  });
});

describe("adding a shard to a running deployment", () => {
  it("is a binding and nothing else: everyone stays put, new accounts can go there, and an account can be moved there", async () => {
    // Launch: one database, two accounts with mail.
    const w = await world();
    const clock = { now: Date.now() };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const alice = w.user("alice"), bob = w.user("bob");
    const [hers, his] = [await inboxFor(alice), await inboxFor(bob)];
    await post(w, hers, { note: "before the shard" });
    await post(w, his, { note: "before the shard" });
    const before = { alice: snapshot(w.raw, "alice"), bob: snapshot(w.raw, "bob") };

    // The deploy that adds SHARD_2: the same code, the same main database, one more binding.
    const added = sqliteD1();
    const env = { ...w.env, SHARD_2: added.d1 } as unknown as Env;
    const { send, as } = client(createApp(env.EXTENSION), env);
    const on = (id: string) => as(`who=${id}`);
    expect(shardNames(env)).toEqual(["main", "SHARD_2"]);
    // Nobody moved and nothing was written: an account with no row is on main, an address with no row is main's.
    expect((await on("alice")("/messages?folder=all")).body.messages).toHaveLength(1);
    expect((await send(his.slug, his.key, { note: "after the shard" })).status).toBe(201);
    expect(theirMessages(w.raw, "bob")).toBe(2);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM shard_accounts")).toBe(0);

    // Opened for new accounts: Carol's data starts on SHARD_2, and the new shard got its tables on first use.
    w.raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('shard_open', 'SHARD_2', 0)").run();
    expect(await placeAccount(env, "carol")).toBe("SHARD_2");
    const carol = on("carol");
    const theirs = (await carol("/inboxes", "POST", { name: "Carol's", mode: "server" })).body;
    expect((await send(theirs.inbox.slug, theirs.api_key, { note: "hi" })).status).toBe(201);
    expect(theirMessages(added.raw, "carol")).toBe(1);
    expect(theirMessages(w.raw, "carol")).toBe(0);

    // And Alice moves there while the cron runs.
    await requestMove(env, "alice", "SHARD_2");
    for (let i = 0; i < 100 && w.raw.prepare("SELECT 1 FROM shard_accounts WHERE phase <> 'home'").get(); i++) {
      await advanceMoves(env);
      clock.now += 10_000;
    }
    expect(await homeOf(env, "alice", true)).toMatchObject({ shard: "SHARD_2", phase: "home" });
    expect(snapshot(added.raw, "alice")).toBe(before.alice);
    expect(theirMessages(w.raw, "alice")).toBe(0);
    expect((await send(hers.slug, hers.key, { note: "on SHARD_2" })).status).toBe(201);
    expect(theirMessages(added.raw, "alice")).toBe(2);
    expect(theirMessages(w.raw, "bob")).toBe(2);
  });
});

describe("two shards", () => {
  it("puts new accounts on the open shard, keeps each account's rows on its own shard, and routes everything there", async () => {
    const w = await world(["SHARD_B"]);
    w.raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('shard_open', 'SHARD_B', 0)").run();
    expect(await placeAccount(w.env, "bob")).toBe("SHARD_B");
    const alice = w.user("alice"), bob = w.user("bob");
    const [hers, his] = [await inboxFor(alice), await inboxFor(bob)];
    const [m1, m2] = [await post(w, hers, { note: "for alice" }), await post(w, his, { note: "for bob" })];

    // Bob's rows are on SHARD_B only, Alice's on main only.
    expect(theirMessages(w.raws.SHARD_B, "bob")).toBe(1);
    expect(theirMessages(w.raws.main, "bob")).toBe(0);
    expect(theirMessages(w.raws.main, "alice")).toBe(1);
    expect(theirMessages(w.raws.SHARD_B, "alice")).toBe(0);
    // His address is in the map; hers needn't be (no row means main), but a new inbox's is written there too.
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM shard_inboxes WHERE slug = ? AND account_id = 'bob'", his.slug)).toBe(1);

    // The dashboard, the read API and the delete each find the right shard.
    expect((await bob.api(`/messages/${m2}`)).status).toBe(200);
    expect((await bob.api(`/messages/${m1}`)).status).toBe(404);
    expect((await alice.api(`/messages/${m2}`)).status).toBe(404);
    const readKey = (await bob.api(`/inboxes/${his.id}/keys`, "POST", { name: "script", scope: "read" })).body.api_key as string;
    const listed = await w.request(`/v1/inbox/${his.slug}/messages`, { headers: { authorization: `Bearer ${readKey}` } });
    expect(((await listed.json()) as { messages: { id: string }[] }).messages.map((m) => m.id)).toEqual([m2]);
    const marked = await w.request(`/v1/inbox/${his.slug}/messages/${m2}`, { method: "PATCH", headers: { authorization: `Bearer ${readKey}`, "content-type": "application/json" }, body: JSON.stringify({ read: true }) });
    expect(marked.status).toBe(200);
    expect(count(w.raws.SHARD_B, "SELECT COUNT(*) AS n FROM messages WHERE id = ? AND read_at IS NOT NULL", m2)).toBe(1);
    expect((await bob.api(`/inboxes/${his.id}`, "DELETE")).status).toBe(200);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM shard_inboxes WHERE slug = ?", his.slug)).toBe(0);
    expect((await w.send(his.slug, his.key, { note: "gone" })).status).toBe(404);
  });

  it("spreads new accounts over the open shards and none onto the global database; a closed shard takes no more", async () => {
    const w = await world(["SHARD_1", "SHARD_2"]);
    const placed = [];
    for (const id of ["a", "b", "c", "d"]) placed.push(await placeAccount(w.env, id));
    expect(placed).toEqual(["SHARD_1", "SHARD_2", "SHARD_1", "SHARD_2"]);
    expect(await placeAccount(w.env, "a")).toBe("SHARD_1"); // placed once
    w.raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('shard_open', 'SHARD_2', 0)").run();
    expect(await placeAccount(w.env, "e")).toBe("SHARD_2");
    expect(await placeAccount(w.env, "f")).toBe("SHARD_2");
    // A list naming no shard this Worker has: every shard is open again, rather than new accounts landing on the global database.
    vi.spyOn(console, "error").mockImplementation(() => {});
    w.raw.prepare("UPDATE settings SET value = 'SHARD_GONE' WHERE key = 'shard_open'").run();
    expect(await placeAccount(w.env, "g")).toBe("SHARD_1");
    // And everything an account does from its first request lands on its shard.
    const g = w.user("g");
    const inbox = await inboxFor(g);
    await post(w, inbox, { note: "first" });
    expect(theirMessages(w.raws.SHARD_1, "g")).toBe(1);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM mappings")).toBe(0);
  });

  it("keeps the deployment's secrets in the main database, whichever shard asks", async () => {
    const w = await world(["SHARD_B"]);
    await placeAccount(w.env, "x");
    const fromMain = await hashVisitor(w.env, "203.0.113.9");
    w.raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('shard_open', 'SHARD_B', 0)").run();
    await placeAccount(w.env, "bob");
    const onB = await accountEnv(w.env, "bob");
    expect(onB.DB).not.toBe(w.env.DB);
    expect(await hashVisitor(onB, "203.0.113.9")).toBe(fromMain);
    expect(count(w.raws.SHARD_B, "SELECT COUNT(*) AS n FROM settings WHERE key = 'instance_secret'")).toBe(0);
  });

  it("keeps accounts apart across shards: Bob reaches nothing of Alice's on another shard", async () => {
    const w = await world(["SHARD_B"]);
    w.raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('shard_open', 'SHARD_B', 0)").run();
    await placeAccount(w.env, "alice-id");
    w.raw.prepare("UPDATE settings SET value = 'main' WHERE key = 'shard_open'").run();
    const two = await twoAccounts({ app: w.app, raw: w.raws.SHARD_B, net: w.net, send: w.send }, w.user("alice-id"), w.user("bob-id"));
    expect(theirMessages(w.raws.SHARD_B, "alice-id")).toBe(1);
    await expectNoReach(two);
  });

  it("makes each shard's retries on that shard, from the cron and from the queue", async () => {
    const w = await world(["SHARD_B"]);
    w.raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('shard_open', 'SHARD_B', 0)").run();
    await placeAccount(w.env, "bob");
    const bob = w.user("bob");
    const inbox = await inboxFor(bob);
    await bob.api(`/inboxes/${inbox.id}/destinations`, "POST", { type: "webhook", name: "Hook", config: { url: "https://hooks.example/in" } });
    w.net.failHooks();
    const id = await post(w, inbox, { note: "retry me" });
    const due = () => w.raws.SHARD_B.prepare("SELECT attempts FROM relay_jobs WHERE message_id = ?").get(id as never) as { attempts: number };
    const before = due().attempts;
    w.raws.SHARD_B.prepare("UPDATE relay_jobs SET next_attempt_at = 1 WHERE message_id = ?").run(id as never);
    await eachShard(w.env, sweepRelays);
    expect(due().attempts).toBe(before + 1);
    // A queue note names the account, so it goes to SHARD_B.
    w.raws.SHARD_B.prepare("UPDATE relay_jobs SET next_attempt_at = 1 WHERE message_id = ?").run(id as never);
    const job = w.raws.SHARD_B.prepare("SELECT relay_id FROM relay_jobs WHERE message_id = ?").get(id as never) as { relay_id: string };
    const acked: string[] = [];
    await takeRetries({ messages: [{ body: { message_id: id, relay_id: job.relay_id, account: "bob" }, ack: () => acked.push("ack"), retry: () => acked.push("retry") }] }, w.env);
    expect(acked).toEqual(["ack"]);
    expect(due().attempts).toBe(before + 2);
  });
});

/** Runs the cron's move step until the move is over, with the clock moved on between runs. */
async function finish(w: Awaited<ReturnType<typeof world>>, clock: { now: number }, budget: number, between?: (step: number) => Promise<void>) {
  for (let step = 0; step < 500; step++) {
    const row = w.raw.prepare("SELECT phase FROM shard_accounts WHERE phase <> 'home'").get() as { phase: string } | undefined;
    if (!row) return step;
    await between?.(step);
    await advanceMoves(w.env, budget);
    clock.now += 10_000;
  }
  throw new Error("The move never finished");
}

describe("moving an account", () => {
  it("copies everything while it keeps working, switches over, and cleans up the old shard", async () => {
    const w = await world(["SHARD_B"]);
    const clock = { now: Date.now() };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const alice = w.user("alice"), bob = w.user("bob");
    const hers = await inboxFor(alice, { filters: { maxFieldLength: 1024 * 1024, maxLinks: null } });
    await alice.api(`/inboxes/${hers.id}/destinations`, "POST", { type: "webhook", name: "Hook", config: { url: "https://hooks.example/in" } });
    await alice.api(`/inboxes/${hers.id}/rules`, "POST", { stage: "relay", name: "Rule", conditions: [{ field: "body.note", op: "exists" }], action: { type: "route_to", target_ids: [] } });
    await alice.api("/settings", "PUT", { default_retention_days: 20 });
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await post(w, hers, { note: `n${i}` }));
    ids.push(await post(w, hers, { title: "Big", message: bigText(40) })); // its body is in R2
    const big = ids[ids.length - 1];
    const bigKey = (w.raw.prepare("SELECT body_key FROM messages WHERE id = ?").get(big as never) as { body_key: string }).body_key;
    expect(bigKey).toBeTruthy();
    const his = await inboxFor(bob);
    await post(w, his, { note: "bob stays" });
    const bobBefore = snapshot(w.raw, "bob");

    await requestMove(w.env, "alice", "SHARD_B");
    let second: { id: string; slug: string; key: string } | null = null;
    // While it copies, a few rows a run, Alice keeps working: new messages, a star, a delete, a new inbox with a message.
    await finish(w, clock, 4, async (step) => {
      const phase = (await homeOf(w.env, "alice", true)).phase;
      if (phase !== "copying" && phase !== "requested") return;
      if (step === 2) ids.push(await post(w, hers, { note: "during" }));
      if (step === 3) expect((await alice.api(`/messages/${ids[0]}`, "PATCH", { starred: true })).status).toBe(200);
      if (step === 4) {
        expect((await alice.api(`/messages/${ids[1]}`, "DELETE")).status).toBe(200);
        ids.splice(1, 1);
      }
      if (step === 5) {
        second = await inboxFor(alice, { name: "Second" });
        ids.push(await post(w, second, { note: "new inbox" }));
      }
      if (step === 9) {
        // Just before the switch-over, what the old shard holds is what the new one must end up with.
        expect(phase).toBe("copying");
      }
    });

    expect(await homeOf(w.env, "alice", true)).toMatchObject({ shard: "SHARD_B", phase: "home" });
    // Everything of hers is on SHARD_B, as it was on main, and nothing is left on main.
    expect(theirMessages(w.raws.SHARD_B, "alice")).toBe(ids.length);
    expect(theirMessages(w.raw, "alice")).toBe(0);
    expect(count(w.raws.SHARD_B, "SELECT starred AS n FROM messages WHERE id = ?", ids[0])).toBe(1);
    expect(count(w.raws.SHARD_B, "SELECT COUNT(*) AS n FROM settings WHERE key = 'u:alice:default_retention_days'")).toBe(1);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'u:alice:%'")).toBe(0);
    for (const t of ["destinations", "inbox_rules", "api_keys"]) {
      expect(count(w.raws.SHARD_B, `SELECT COUNT(*) AS n FROM ${t} WHERE ${t === "inbox_rules" ? "inbox_id" : "mapping_id"} IN (SELECT id FROM mappings WHERE user_id = 'alice')`), t).toBeGreaterThan(0);
    }
    // Her R2 body is still there, and the old shard's clean-up won't take it.
    expect(w.r2.objects.has(bigKey)).toBe(true);
    await eachShard(w.env, emptyTrash);
    expect(w.r2.objects.has(bigKey)).toBe(true);
    // The old shard is as it was before the move, for everyone else, and has nothing of the move left.
    expect(snapshot(w.raw, "bob")).toBe(bobBefore);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'shard_move_%' OR name = 'shard_dirty'")).toBe(0);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM shard_accounts WHERE account_id = 'alice' AND shard = 'SHARD_B' AND phase = 'home'")).toBe(1);

    // And she carries on, on SHARD_B: posts, the dashboard, reading her big message.
    const after = await post(w, hers, { note: "after" });
    expect(theirMessages(w.raws.SHARD_B, "alice")).toBe(ids.length + 1);
    expect((await alice.api(`/messages/${after}`)).status).toBe(200);
    expect((await alice.api(`/messages/${big}`)).text).toContain("the-very-end");
    expect((await w.send(second!.slug, second!.key, { note: "still here" })).status).toBeLessThan(300);
  });

  it("ends up with exactly what the old shard held at the switch-over", async () => {
    const w = await world(["SHARD_B"]);
    const clock = { now: Date.now() };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const alice = w.user("alice");
    const hers = await inboxFor(alice);
    for (let i = 0; i < 7; i++) await post(w, hers, { note: `n${i}` });
    await requestMove(w.env, "alice", "SHARD_B");
    let before = "";
    // A move from main can be cancelled; this one isn't. Snapshot the old shard on the last run before the switch.
    await finish(w, clock, 3, async () => {
      if ((await homeOf(w.env, "alice", true)).phase === "copying") before = snapshot(w.raw, "alice");
    });
    expect(snapshot(w.raws.SHARD_B, "alice")).toBe(before);
    // And back again, to main: the row goes, since no row means main.
    await requestMove(w.env, "alice", "main");
    await finish(w, clock, 50);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM shard_accounts WHERE account_id = 'alice'")).toBe(0);
    expect(snapshot(w.raw, "alice")).toBe(before);
    expect(theirMessages(w.raws.SHARD_B, "alice")).toBe(0);
  });

  it("can be cancelled before the switch-over: the account stays put and the copy is deleted", async () => {
    const w = await world(["SHARD_B"]);
    const clock = { now: Date.now() };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const alice = w.user("alice");
    const hers = await inboxFor(alice, { filters: { maxFieldLength: 1024 * 1024, maxLinks: null } });
    for (let i = 0; i < 6; i++) await post(w, hers, { message: bigText(20) });
    const before = snapshot(w.raw, "alice");
    const objects = w.r2.objects.size;
    await requestMove(w.env, "alice", "SHARD_B");
    for (let i = 0; i < 4; i++) await advanceMoves(w.env, 3);
    expect(theirMessages(w.raws.SHARD_B, "alice")).toBeGreaterThan(0);
    expect(await cancelMove(w.env, "alice")).toBe(true);
    await finish(w, clock, 3);
    expect(await homeOf(w.env, "alice", true)).toMatchObject({ shard: "main", phase: "home" });
    expect(snapshot(w.raw, "alice")).toBe(before);
    expect(theirMessages(w.raws.SHARD_B, "alice")).toBe(0);
    await eachShard(w.env, emptyTrash);
    expect(w.r2.objects.size).toBe(objects);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'shard_move_%'")).toBe(0);
  });

  it("refuses a move to a shard this Worker has no binding for, and changes nothing", async () => {
    const w = await world(["SHARD_B"]);
    const alice = w.user("alice");
    await inboxFor(alice);
    const before = snapshot(w.raw, "alice");
    vi.spyOn(console, "error").mockImplementation(() => {});
    await requestMove(w.env, "alice", "SHARD_GONE");
    await advanceMoves(w.env);
    expect(await homeOf(w.env, "alice", true)).toMatchObject({ shard: "main", phase: "home" });
    expect(snapshot(w.raw, "alice")).toBe(before);
  });

  it("holds the account's requests during the switch-over, then sends them to the new shard", async () => {
    const w = await world(["SHARD_B"]);
    const alice = w.user("alice");
    const hers = await inboxFor(alice);
    await readyShard(w.env, "SHARD_B");
    // As if the cron were in the middle of the switch-over: sealed now, switched 300 ms later.
    w.raw.prepare("INSERT INTO shard_accounts (account_id, shard, phase, other_shard, phase_at, progress, updated_at) VALUES ('alice', 'main', 'sealed', 'SHARD_B', ?, '', 0)").run(Date.now() as never);
    for (const t of ["mappings", "api_keys"]) {
      for (const row of w.raw.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]) {
        const cols = Object.keys(row);
        w.raws.SHARD_B.prepare(`INSERT INTO ${t} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...(cols.map((c) => row[c]) as never[]));
      }
    }
    // (A real switch-over starts only after every Worker's kept answer has run out; this one starts at once.)
    forgetRoute(w.env, "alice");
    setTimeout(() => void w.raw.prepare("UPDATE shard_accounts SET shard = 'SHARD_B', phase = 'draining', other_shard = 'main' WHERE account_id = 'alice'").run(), 300);
    const started = Date.now();
    const id = await post(w, hers, { note: "waited" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(count(w.raws.SHARD_B, "SELECT COUNT(*) AS n FROM messages WHERE id = ?", id)).toBe(1);
    expect(count(w.raw, "SELECT COUNT(*) AS n FROM messages WHERE id = ?", id)).toBe(0);
  });

  it("stops waiting for a switch-over that was cut short", async () => {
    const w = await world(["SHARD_B"]);
    const alice = w.user("alice");
    await inboxFor(alice);
    w.raw.prepare("INSERT INTO shard_accounts (account_id, shard, phase, other_shard, phase_at, progress, updated_at) VALUES ('alice', 'main', 'sealed', 'SHARD_B', ?, '', 0)").run((Date.now() - 60_000) as never);
    const started = Date.now();
    expect((await alice.api("/inboxes")).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(200);
    await advanceMoves(w.env);
    expect((await homeOf(w.env, "alice", true)).phase).toBe("copying");
  });
});

describe("what a move covers", () => {
  it("knows every table: each is moved with the account or left behind on purpose", async () => {
    const { d1, raw } = sqliteD1();
    await migrate(d1);
    const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    const known = new Set([...ACCOUNT_TABLES.map((p) => p.table), ...LEFT_BEHIND]);
    expect(tables.filter((t) => !known.has(t)), "a new table: say in shard-move.ts whether an account's rows in it move with the account").toEqual([]);
  });

  it("never writes more values into one statement than D1 takes (100)", async () => {
    const { d1, raw } = sqliteD1();
    await migrate(d1);
    for (const p of ACCOUNT_TABLES) expect((raw.prepare(`PRAGMA table_info(${p.table})`).all() as unknown[]).length, p.table).toBeLessThanOrEqual(100);
  });
});
