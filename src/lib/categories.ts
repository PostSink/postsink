// How a category looks, and what is done to categories from more than one place.

import { api } from "@/lib/api";
import { CATEGORY_FIELD, SOURCE_FIELD, type Condition, type Rule } from "@shared/rules";
import type { Category, CategoryColor, Source } from "@shared/sources";

const HUES: Record<CategoryColor, number | null> = { blue: 250, green: 150, purple: 295, orange: 55, pink: 350, teal: 195, yellow: 95, red: 25, gray: null };

const paint = (color: string) => {
  const hue = HUES[color as CategoryColor] ?? null;
  return { "--h": hue ?? 60, "--c": hue === null ? 0.12 : 1 } as React.CSSProperties;
};
/** For an element with `cat-dot` or `cat-chip` (index.css), which take their colour from these. */
export const categoryStyle = (color: string): React.CSSProperties => paint(color);

export const byId = <T extends { id: string }>(list: T[]): Map<string, T> => new Map(list.map((x) => [x.id, x]));

/** Adds and removes categories on posts, as many as there are. */
export async function setCategories(ids: string[], change: { add?: string[]; remove?: string[] }): Promise<void> {
  // The server takes at most 200 at a time.
  for (let i = 0; i < ids.length; i += 200) await api("/messages/bulk/categories", { method: "POST", body: { ids: ids.slice(i, i + 200), add: change.add ?? [], remove: change.remove ?? [] } });
}

/** How far back a rule is taken over posts that are already here: 50 to a page. */
const MAX_PAGES = 200;

/** Files the posts already in the inbox that match a category rule. `more`: there were older ones it didn't get to. */
export async function applyRule(inboxId: string, ruleId: string): Promise<{ matched: number; more: boolean }> {
  let matched = 0;
  let before: number | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r: { matched: number; next: number | null } = await api(`/inboxes/${inboxId}/rules/${encodeURIComponent(ruleId)}/apply`, { method: "POST", body: before === null ? {} : { before } });
    matched += r.matched;
    if (r.next === null) return { matched, more: false };
    before = r.next;
  }
  return { matched, more: true };
}

/** The categories a source's posts are put in, all of them or some, by the rules that name that source. */
export function categoriesOfSource(rules: Rule[], sourceId: string): string[] {
  return [...new Set(rules.flatMap((r) => (r.enabled && r.action.type === "label" && r.source_ids.includes(sourceId) ? r.action.category_ids : [])))];
}

/** The rules that put posts in a category. */
export const rulesFilling = (rules: Rule[], categoryId: string): Rule[] => rules.filter((r) => r.action.type === "label" && r.action.category_ids.includes(categoryId));

/** Conditions on a source or a category hold ids; people read names. */
export function namedValues(c: Condition, sources: Source[], categories: Category[]): string[] | null {
  const list = c.field === SOURCE_FIELD ? sources : c.field === CATEGORY_FIELD ? categories : null;
  return list && c.value.split("\n").filter(Boolean).map((id) => list.find((x) => x.id === id)?.name ?? "one that was deleted");
}
export const FIELD_NAMES: Record<string, string> = { [SOURCE_FIELD]: "source", [CATEGORY_FIELD]: "category" };
