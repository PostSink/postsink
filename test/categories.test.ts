import { describe, expect, it } from "vitest";
import { pathFor, readPath } from "../src/lib/scope";

// One inbox with categories: what was a separate inbox is a category of the one inbox, and the dashboard's addresses say so.
describe("dashboard addresses for categories", () => {
  it("a category's messages and folders", () => {
    expect(pathFor("messages", "c1")).toBe("/mail/category/c1");
    expect(pathFor("spam", "c1")).toBe("/mail/category/c1/spam");
    expect(pathFor("messages")).toBe("/mail");
    expect(pathFor("starred")).toBe("/mail/starred");
  });

  it("reads them back", () => {
    expect(readPath("/mail/category/c1")).toEqual({ view: "messages", inbox: "c1" });
    expect(readPath("/mail/category/c1/trash")).toEqual({ view: "trash", inbox: "c1" });
    expect(readPath("/mail")).toEqual({ view: "messages", inbox: undefined });
    expect(readPath("/categories/c1")).toEqual({ view: null, inbox: "c1" });
    expect(readPath("/categories/new")).toEqual({ view: null, inbox: undefined });
  });

  it("still reads addresses from when each was an inbox", () => {
    expect(readPath("/mail/inbox/c1/failed")).toEqual({ view: "failed", inbox: "c1" });
    expect(readPath("/inboxes/c1")).toEqual({ view: null, inbox: "c1" });
  });
});
