// Where in the dashboard you are, as two things: which view, and of which category of the inbox (none means all of them).
// The sidebar changes either one and keeps the other, so both live in the address. (`inbox` below is a category's id: a
// category is what was a separate inbox, and is still stored as one. Addresses from before, `/mail/inbox/<id>`, still read.)

export type View = "insights" | "messages" | "starred" | "archived" | "spam" | "trash" | "failed";

export function pathFor(view: View, inbox?: string): string {
  if (view === "insights") return inbox ? `/insights/${inbox}` : "/insights";
  const base = inbox ? `/mail/category/${inbox}` : "/mail";
  return view === "messages" ? base : `${base}/${view}`;
}

/** `view` is null on pages that aren't a view of messages (settings). */
export function readPath(pathname: string): { view: View | null; inbox?: string } {
  const insights = pathname.match(/^\/insights(?:\/([^/]+))?\/?$/);
  if (insights) return { view: "insights", inbox: insights[1] };
  const mail = pathname.match(/^\/mail(?:\/(?:category|inbox)\/([^/]+))?(?:\/(starred|archived|spam|trash|failed))?\/?$/);
  if (mail) return { view: (mail[2] as View | undefined) ?? "messages", inbox: mail[1] };
  return { view: null, inbox: pathname.match(/^\/(?:categories|inboxes)\/(?!new\b)([^/]+)/)?.[1] };
}
