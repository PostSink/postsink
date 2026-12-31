import { describe, expect, it } from "vitest";
import { movedPath, pathFor, readPath, settingsPath } from "../src/lib/scope";

// One inbox with categories: the dashboard's addresses say which view, and of which category.
describe("dashboard addresses", () => {
  it("a category's posts and folders", () => {
    expect(pathFor("messages", "c1")).toBe("/mail/category/c1");
    expect(pathFor("spam", "c1")).toBe("/mail/category/c1/spam");
    expect(pathFor("messages")).toBe("/mail");
    expect(pathFor("starred")).toBe("/mail/starred");
    expect(pathFor("insights", "c1")).toBe("/insights/c1");
  });

  it("reads them back", () => {
    expect(readPath("/mail/category/c1")).toEqual({ view: "messages", category: "c1" });
    expect(readPath("/mail/category/c1/trash")).toEqual({ view: "trash", category: "c1" });
    expect(readPath("/mail")).toEqual({ view: "messages", category: undefined });
    expect(readPath(settingsPath())).toEqual({ view: null });
  });

  it("sends addresses from before the one inbox to where that is now", () => {
    expect(movedPath("/inboxes/i1", "?tab=relays")).toBe("/inbox-settings?tab=relays");
    expect(movedPath("/categories/i1", "")).toBe("/inbox-settings");
    expect(movedPath("/categories/new", "?first=1")).toBe("/mail");
    expect(movedPath("/mail/inbox/i1/failed", "?m=m1")).toBe("/mail/failed?m=m1");
    expect(movedPath("/mail/category/c1", "")).toBeNull();
  });
});
