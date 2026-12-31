// What the dashboard's requests cost on a big inbox: `npm run bench`. The real API on a real D1 (workerd's, on this computer), so
// the rows read are what Cloudflare would count. Each trip to the database is held up by TRIP_MS, as one to another city is:
// a request's time is mostly how many trips it makes one after another, which is what `trips` counts.

import { fileURLToPath } from "node:url";
import { it } from "vitest";
import { getPlatformProxy } from "wrangler";
import { admin } from "../worker/routes/admin";
import { migrate } from "../worker/schema";
import type { Env } from "../worker/env";

const POSTS = Number(process.env.BENCH_POSTS ?? 60_000);
const TRIP_MS = Number(process.env.BENCH_TRIP_MS ?? 30);

/** `db`, noting what each request asks of it. */
function watched(db: D1Database) {
  const seen = { queries: 0, rows: 0, sql: 0, trips: 0 };
  let finished = 0;
  async function trip<T>(run: () => Promise<T>, results: (r: T) => D1Result[]): Promise<T> {
    const mine = finished + 1;
    await new Promise((r) => setTimeout(r, TRIP_MS));
    const r = await run();
    finished = Math.max(finished, mine);
    seen.trips = Math.max(seen.trips, mine);
    for (const x of results(r)) { seen.queries++; seen.rows += x.meta.rows_read ?? 0; seen.sql += x.meta.duration ?? 0; }
    return r;
  }
  const real = new WeakMap<object, D1PreparedStatement>();
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => {
    const w = {
      bind: (...a: unknown[]) => wrap(s.bind(...a)),
      all: () => trip(() => s.all(), (r) => [r]),
      run: () => trip(() => s.run(), (r) => [r]),
      first: async (column?: string) => {
        const row = ((await trip(() => s.all(), (r) => [r])).results[0] ?? null) as Record<string, unknown> | null;
        return column && row ? row[column] : row;
      },
    } as unknown as D1PreparedStatement;
    real.set(w, s);
    return w;
  };
  const d1 = {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: (list: D1PreparedStatement[]) => trip(() => db.batch(list.map((s) => real.get(s)!)), (r) => r),
  } as unknown as D1Database;
  return { d1, take: () => { const was = { ...seen }; Object.assign(seen, { queries: 0, rows: 0, sql: 0, trips: 0 }); finished = 0; return was; } };
}

it("the dashboard on a big inbox", async () => {
  const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath: fileURLToPath(new URL("./wrangler.jsonc", import.meta.url)), persist: false });
  const raw = proxy.env.DB;
  await migrate(raw);
  const db = watched(raw);
  const env = { DB: db.d1 } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  let cookie = "";
  const ask = (path: string, method = "GET", body?: unknown) =>
    admin.request(path, { method, headers: { cookie, origin: "http://localhost", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env, ctx);
  cookie = ((await ask("/setup", "POST", { password: "a-long-test-password" })).headers.get("set-cookie") ?? "").split(";")[0];
  const { inbox } = (await (await ask("/inbox")).json()) as any;
  const at = `/inboxes/${inbox.id}`;
  const source = async (name: string) => ((await (await ask(`${at}/sources`, "POST", { type: "key", name })).json()) as any).source.id as string;
  const [busy, rare] = [await source("Busy"), await source("Rare")];
  const cats: string[] = [];
  for (let i = 0; i < 12; i++) cats.push(((await (await ask(`${at}/categories`, "POST", { name: `Category ${i}` })).json()) as any).category.id);

  // One post in 50 is unread, one in 500 archived, one in 3000 from the rare source. Each is in one category; the first holds half.
  const start = Date.now() - POSTS * 60_000;
  for (let from = 0; from < POSTS; from += 5000) {
    const n = `WITH RECURSIVE n(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ${Math.min(from + 5000, POSTS)})`;
    await raw.batch([
      raw.prepare(`${n} INSERT INTO messages (id, mapping_id, status, payload, subject, headers, body, auth_via, read_at, archived_at, source_id, created_at)
        SELECT printf('m%07d', i), ?1, 'received', '[]', '', '{"content-type":"application/json"}', json_object('title', 'Report ' || i, 'message', printf('%.*c', 500, 'x')), 'api_key',
          CASE WHEN i % 50 = 0 THEN NULL ELSE 1 END, CASE WHEN i % 500 = 7 THEN 1 END, CASE WHEN i % 3000 = 5 THEN ?2 ELSE ?3 END, ?4 + i * 60000 FROM n`).bind(inbox.id, rare, busy, start),
      raw.prepare(`${n} INSERT INTO message_categories (message_id, category_id, at)
        SELECT printf('m%07d', i), json_extract(?1, '$[' || (CASE WHEN i % 2 = 0 THEN 0 ELSE 1 + (i / 2) % 11 END) || ']'), ?2 + i * 60000 FROM n`).bind(JSON.stringify(cats), start),
    ]);
  }

  const id = `m${String(POSTS - 2).padStart(7, "0")}`;
  const table: Record<string, unknown>[] = [];
  const measure = async (name: string, path: string, method = "GET", body?: unknown) => {
    const times: number[] = [];
    let cost = db.take();
    for (let i = 0; i < 5; i++) {
      db.take();
      const t = performance.now();
      const r = await ask(path, method, body);
      await r.text();
      if (!r.ok) throw new Error(`${name}: ${r.status}`);
      times.push(performance.now() - t);
      cost = db.take();
    }
    table.push({ request: name, "ms (median)": Math.round(times.sort((a, b) => a - b)[2]), trips: cost.trips, queries: cost.queries, "rows read": cost.rows, "sql ms": Number(cost.sql.toFixed(1)) });
  };
  await measure("All Posts", "/messages?limit=30&folder=inbox");
  await measure("All Posts, unread", "/messages?limit=30&folder=inbox&unread=1");
  await measure("Archived", "/messages?limit=30&folder=archived");
  await measure("a category", `/messages?limit=30&folder=inbox&category=${cats[0]}`);
  await measure("a category, unread", `/messages?limit=30&folder=inbox&unread=1&category=${cats[1]}`);
  await measure("a quiet source", `/messages?limit=30&folder=inbox&source=${rare}`);
  await measure("a category, a quiet source", `/messages?limit=30&folder=inbox&category=${cats[1]}&source=${rare}`);
  await measure("open a post", `/messages/${id}`);
  await measure("mark a post read", `/messages/${id}`, "PATCH", { read: true });
  await measure("sidebar: categories", "/inbox");
  await measure("sidebar: folders", "/inboxes");
  console.log(`${POSTS} posts, ${TRIP_MS} ms to the database`);
  console.table(table);
  await proxy.dispose();
});
