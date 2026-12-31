// An inbox's address is made once and never again: it is in people's forms and webhooks, and only they can change it there.
// Every update of the database is tried here from every version before it, so a later one that touches an address fails.

import { describe, expect, it } from "vitest";
import { ensureOne } from "../worker/one";
import { migrate, MIGRATIONS } from "../worker/schema";
import type { Env } from "../worker/env";
import { sqliteD1 } from "./helpers/d1";

type Db = ReturnType<typeof sqliteD1>;
const addresses = (raw: Db["raw"], columns = "id, slug, short") => raw.prepare(`SELECT ${columns} FROM mappings ORDER BY id`).all();

/** An inbox as that version of the database would have it: every column that has to be filled in, and its addresses. */
function insert(raw: Db["raw"], id: string) {
  const columns = raw.prepare("PRAGMA table_info(mappings)").all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const known: Record<string, string | number> = { id, slug: `slug-${id}`, short: `short${id}`, mode: "browser", kind: "generic" };
  const used = columns.filter((c) => c.name in known || (c.notnull && c.dflt_value === null));
  raw.prepare(`INSERT INTO mappings (${used.map((c) => c.name).join(", ")}) VALUES (${used.map(() => "?").join(", ")})`)
    .run(...used.map((c) => known[c.name] ?? (c.type === "INTEGER" ? 1 : `${c.name}@example.com`)));
}

describe("an inbox's address", () => {
  const SHORT_SINCE = 24;
  it.each(MIGRATIONS.map((m) => m.version))("is the same after updating from version %i", async (from) => {
    const { d1, raw } = sqliteD1();
    await migrate(d1, MIGRATIONS.filter((m) => m.version <= from));
    insert(raw, "a");
    insert(raw, "b");
    const columns = from >= SHORT_SINCE ? "id, slug, short" : "id, slug";
    const before = addresses(raw, columns);
    await migrate(d1);
    expect(addresses(raw, columns)).toEqual(before);
    // An update that was cut short runs again.
    const settled = addresses(raw);
    for (const m of MIGRATIONS.filter((x) => x.version > from)) await m.run(d1);
    expect(addresses(raw)).toEqual(settled);
  });

  it("is the same every time the one inbox is asked for", async () => {
    const { d1, raw } = sqliteD1();
    await migrate(d1);
    const env = { DB: d1 } as unknown as Env;
    const made = await ensureOne(env);
    const [again, together] = [await ensureOne(env), await Promise.all([ensureOne(env), ensureOne(env)])];
    for (const x of [again, ...together]) expect([x.id, x.slug, x.short]).toEqual([made.id, made.slug, made.short]);
    expect(addresses(raw)).toHaveLength(1);
  });
});
