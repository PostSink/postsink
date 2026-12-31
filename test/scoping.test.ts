// With accounts, every dashboard query on an account's data has to stay inside that account. tenancy.test.ts checks this
// by trying every route as someone else. This file checks it where it is written: each piece of code that touches an
// account's tables either runs under a path whose inbox or message the dashboard has already checked (admin.ts), or
// filters by owner itself and is listed here, so a new query can't quietly forget.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ownedBy, ownedMessages, getInboxById, UnscopedQueryError } from "../worker/inboxes";
import type { Env } from "../worker/env";
import type { Extension } from "../worker/extension";

const DIR = join(__dirname, "../worker/routes/admin");

/** Tables that hold an account's things. */
const TABLES = /\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:mappings|messages|api_keys|destinations|inbox_rules|relay_jobs|sources|categories|message_categories)\b/i;

/** Paths whose `:id` the dashboard checks belongs to the signed-in account before the route runs (admin.ts). */
const CHECKED = /^\/(?:inboxes|messages)\/:id(?:\/|$)/;

/** Code under no checked path that reaches an account's tables, and how each keeps to the signed-in account. */
const FILTERS_ITSELF: Record<string, string> = {
  "GET /inboxes": "listInboxesWithStats filters with ownedBy",
  "POST /inboxes": "counts with ownedBy and writes the new inbox with the account's id",
  "GET /sources/:sourceId/icon": "ownedMessages is in the WHERE",
  "GET /messages": "ownedBy is the first condition of the WHERE",
  "POST /messages/bulk": "acts only on the ids ownMessageIds returns",
  "GET /export": "ownedMessages is the first condition of the WHERE",
  "POST /messages/read-all": "ownedMessages is in the WHERE",
  "GET /analytics": "every query has ownedMessages or ownedBy",
  "GET /instance": "counts inboxes with ownedBy",
  "function putAddress": "looks the inbox up with getInboxById, which filters with ownedBy",
  "function allInboxes": "ownedBy",
  "function toRecords": "reads rows a caller already filtered, and inboxes through allInboxes",
  "function failedEmail": "called only from /messages/:id routes",
  "function saveAddresses": "called only from /inboxes/:id routes",
  "function targetIds": "called only from /inboxes/:id routes, for the inbox they checked",
  "function createKey": "called for an inbox the caller just made or checked",
  "function ownMessageIds": "ownedMessages",
  "GET /inbox": "ensureOne and getOne find the inbox with ownedBy; everything else is asked for by that inbox's id",
  "POST /messages/bulk/categories": "getOne, and recategorize holds both the messages and the categories to the account's own",
  "POST /messages/bulk/similar": "acts only on the ids ownMessageIds returns, in the inbox getOne finds",
  "function theOne": "called only from /inboxes/:id routes",
  "function categoryRefused": "called only from /inboxes/:id routes, for the inbox they checked",
  "function emailFirstWebsite": "called for the inbox the route just checked, and writes with ownedBy",
  "function theSource": "called only from /inboxes/:id routes; lists the sources of the inbox theOne checked",
  "function known": "called only from /inboxes/:id routes, for the inbox they checked",
};

interface Piece { name: string; code: string }

/** A file cut into its route handlers and top-level functions. */
function pieces(source: string): Piece[] {
  const lines = source.split("\n");
  const out: Piece[] = [];
  let current: Piece | null = null;
  for (const line of lines) {
    const route = /^\w+\.(get|post|put|patch|delete)\("([^"]+)"/.exec(line);
    const fn = /^(?:export )?(?:async )?function (\w+)/.exec(line);
    if (route || fn) {
      current = { name: route ? `${route[1].toUpperCase()} ${route[2]}` : `function ${fn![1]}`, code: "" };
      out.push(current);
    } else if (/^\S/.test(line) && !/^[})\]]/.test(line)) current = null;
    if (current) current.code += line + "\n";
  }
  return out;
}

describe("dashboard queries stay inside the signed-in account", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".ts"));

  it("finds the dashboard's code", () => {
    expect(files.length).toBeGreaterThan(5);
    expect(readFileSync(join(DIR, "../admin.ts"), "utf8")).toMatch(/admin\.use\("\/inboxes\/:id\/\*"[\s\S]*admin\.use\("\/messages\/:id\/\*"/);
  });

  for (const file of files) {
    it(`${file}: every query on an account's data is under a checked path or filters by owner`, () => {
      const unchecked = pieces(readFileSync(join(DIR, file), "utf8"))
        .filter((p) => TABLES.test(p.code) || /\b(?:ownedBy|ownedMessages|getInboxById|listInboxesWithStats|ownMessageIds)\(/.test(p.code))
        .filter((p) => p.name.startsWith("function") || !CHECKED.test(p.name.split(" ")[1]))
        .map((p) => p.name)
        .filter((name) => !(name in FILTERS_ITSELF));
      expect(unchecked, "Add an owner filter (ownedBy / ownedMessages) and list the code in FILTERS_ITSELF, or move it under a checked path").toEqual([]);
    });
  }

  it("lists nothing that no longer exists", () => {
    const all = new Set(files.flatMap((f) => pieces(readFileSync(join(DIR, f), "utf8")).map((p) => p.name)));
    expect(Object.keys(FILTERS_ITSELF).filter((name) => !all.has(name))).toEqual([]);
  });
});

describe("with accounts, a query outside any account fails", () => {
  const extension = {} as Extension;
  const operator = { EXTENSION: extension } as unknown as Env;

  it("refuses to build an owner filter with no account", () => {
    expect(() => ownedBy(operator)).toThrow(UnscopedQueryError);
    expect(() => ownedMessages(operator)).toThrow(UnscopedQueryError);
  });

  it("refuses to look an inbox up with no account", async () => {
    await expect(getInboxById(operator, "x")).rejects.toThrow(UnscopedQueryError);
  });

  it("filters by the account when there is one, and not at all without accounts", () => {
    expect(ownedBy({ ...operator, TENANT: "u1" } as Env)).toEqual({ sql: "user_id = ?", args: ["u1"] });
    expect(ownedBy({} as Env)).toEqual({ sql: "1 = 1", args: [] });
  });
});
