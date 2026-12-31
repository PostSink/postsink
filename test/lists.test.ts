// What the dashboard shows of a list before it has arrived, from the lists it holds.

import { describe, expect, it } from "vitest";
import { firstLook, withRead, type MessageFilters, type MessageList } from "../src/lib/lists";
import type { MessageRecord } from "../shared/types";

const post = (id: string, over: Partial<MessageRecord> = {}): MessageRecord =>
  ({ id, status: "received", read: true, starred: false, archived: false, trashed: false, categories: [], deliveries: [], forward_status: null, source_id: null, created_at: Number(id.slice(1)), ...over }) as MessageRecord;
const list = (...messages: MessageRecord[]): MessageList => ({ pages: [{ messages, next_before: 5 }], pageParams: [undefined] });
const ids = (held: MessageList[], f: MessageFilters) => firstLook(held, f)?.pages[0].messages.map((m) => m.id);

describe("a list's first look", () => {
  const all = list(post("m9", { categories: ["a"], read: false }), post("m8", { source_id: "s" }), post("m7", { categories: ["a", "b"], starred: true }));
  const archived = list(post("m6", { archived: true, categories: ["a"] }));
  it("has the posts that belong in it, newest first, and no others", () => {
    expect(ids([archived, all], { folder: "inbox", category: "a" })).toEqual(["m9", "m7"]);
    expect(ids([archived, all], { folder: "inbox", category: "a", unread: true })).toEqual(["m9"]);
    expect(ids([archived, all], { folder: "inbox", source: "s" })).toEqual(["m8"]);
    expect(ids([archived, all], { folder: "archived", category: "a" })).toEqual(["m6"]);
    expect(ids([archived, all], { folder: "starred" })).toEqual(["m7"]);
  });
  it("is nothing when nothing is known, so the page says it is loading", () => {
    expect(firstLook([all], { folder: "spam" })).toBeUndefined();
    expect(firstLook([all], { folder: "inbox", search: "x" })).toBeUndefined();
    expect(firstLook([], { folder: "inbox" })).toBeUndefined();
  });
  it("believes the newest answer about a post", () => {
    expect(ids([list(post("m9", { trashed: true })), all], { folder: "inbox", category: "a" })).toEqual(["m7"]);
  });
  it("marks one post as read, and leaves other lists alone", () => {
    expect(withRead(all, "m9").pages[0].messages.map((m) => m.read)).toEqual([true, true, true]);
    expect(withRead(all, "m8")).toBe(all);
  });
});
