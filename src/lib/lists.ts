// The lists of posts this browser already holds, put to use: what another list will show before it has arrived, and a post that
// was just read, without asking for everything again.

import type { MessageRecord } from "@shared/types";

export type Folder = "inbox" | "starred" | "spam" | "archived" | "all" | "failed" | "trash";
export interface MessageFilters { category?: string; source?: string; folder?: Folder; unread?: boolean; search?: string }
export interface MessagePage { messages: MessageRecord[]; next_before: number | null }
export interface MessageList { pages: MessagePage[]; pageParams: (number | undefined)[] }

/** Whether a post belongs in a list, as the server has it (folderOf in worker/routes/admin/messages.ts). A search can't be told from here. */
function belongs(m: MessageRecord, f: MessageFilters): boolean {
  if (f.search || (f.category && !m.categories.includes(f.category)) || (f.source && m.source_id !== f.source) || (f.unread && m.read)) return false;
  if (f.folder === "trash") return m.trashed;
  if (m.trashed) return false;
  if (f.folder === "spam") return m.status !== "received";
  if (m.status !== "received") return false;
  switch (f.folder) {
    case "archived": return m.archived;
    case "starred": return m.starred;
    case "failed": return m.forward_status === "failed" || m.deliveries.some((d) => d.status === "failed");
    case "all": return true;
    default: return !m.archived;
  }
}

/** What a list can show at once, from the posts in `held` (the newest answers first); undefined when none of them belong in it. */
export function firstLook(held: MessageList[], f: MessageFilters): MessageList | undefined {
  const known = new Map<string, MessageRecord>();
  for (const list of held) for (const page of list.pages) for (const m of page.messages) if (!known.has(m.id)) known.set(m.id, m);
  const messages = [...known.values()].filter((m) => belongs(m, f)).sort((a, b) => b.created_at - a.created_at).slice(0, 30);
  return messages.length ? { pages: [{ messages, next_before: null }], pageParams: [undefined] } : undefined;
}

/** A list with one post marked as read; the same list when it isn't in it. */
export function withRead(list: MessageList, id: string): MessageList {
  if (!list.pages.some((p) => p.messages.some((m) => m.id === id && !m.read))) return list;
  return { ...list, pages: list.pages.map((p) => ({ ...p, messages: p.messages.map((m) => (m.id === id ? { ...m, read: true } : m)) })) };
}
