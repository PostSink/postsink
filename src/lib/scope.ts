// Where in the dashboard you are: which view of the posts, and of which category (none means all of them). Both live in the
// address. Addresses from when each category was an inbox of its own (`/mail/inbox/<id>`) still read.

export type View = "insights" | "messages" | "starred" | "archived" | "spam" | "trash" | "failed";

export function pathFor(view: View, category?: string): string {
  if (view === "insights") return category ? `/insights/${category}` : "/insights";
  const base = category ? `/mail/category/${category}` : "/mail";
  return view === "messages" ? base : `${base}/${view}`;
}

export const SETTINGS_PATH = "/inbox-settings";
export type SettingsTab = "connect" | "rules" | "relays" | "categories" | "settings";
export const settingsPath = (tab?: SettingsTab): string => (tab && tab !== "connect" ? `${SETTINGS_PATH}?tab=${tab}` : SETTINGS_PATH);

/** `view` is null on pages that aren't a view of posts (settings). */
export function readPath(pathname: string): { view: View | null; category?: string } {
  const insights = pathname.match(/^\/insights(?:\/([^/]+))?\/?$/);
  if (insights) return { view: "insights", category: insights[1] };
  const mail = pathname.match(/^\/mail(?:\/(?:category|inbox)\/([^/]+))?(?:\/(starred|archived|spam|trash|failed))?\/?$/);
  if (mail) return { view: (mail[2] as View | undefined) ?? "messages", category: mail[1] };
  return { view: null };
}

/** Where an address from before the one inbox leads now, or null when it isn't one. Relay emails and bookmarks still have them. */
export function movedPath(pathname: string, search: string): string | null {
  if (/^\/(inboxes|categories)\/new\/?$/.test(pathname)) return "/mail";
  if (/^\/(inboxes|categories)(\/|$)/.test(pathname)) return SETTINGS_PATH + search;
  if (pathname.startsWith("/mail/inbox/")) return pathname.replace(/^\/mail\/inbox\/[^/]+/, "/mail") + search;
  return null;
}
