import { api } from "@/lib/api";
import { buildCsv, buildJson, unpackRow, type ExportRow } from "@/lib/csv";
import type { Inbox } from "@shared/types";

export type ExportFormat = "csv" | "json";
const MAX_ROWS = 250_000;

interface Page { rows: ExportRow[]; total?: number; next_before: string | null }

/**
 * Pulls every message in pages and builds the file here in the browser (the Worker only pages through rows, so a big export
 * is cheap for it). Reports progress as it goes.
 */
export async function exportMessages(o: {
  inbox?: string; folder: "inbox" | "all"; format: ExportFormat; onProgress?: (done: number, total: number) => void; extra?: Record<string, unknown>;
}): Promise<{ count: number; filename: string }> {
  const rows: ExportRow[] = [];
  let before: string | null = null;
  let total = 0;
  do {
    const p: URLSearchParams = new URLSearchParams({ folder: o.folder, limit: "1000" });
    if (o.inbox) p.set("inbox", o.inbox);
    if (before) p.set("before", before);
    const page: Page = await api<Page>(`/export?${p}`);
    if (page.total !== undefined) total = page.total;
    rows.push(...(await Promise.all(page.rows.map(unpackRow))));
    o.onProgress?.(rows.length, total);
    before = page.next_before;
    if (rows.length >= MAX_ROWS) throw new Error(`That's more than ${MAX_ROWS.toLocaleString()} messages. Export one category at a time.`);
  } while (before);

  const text = o.format === "csv" ? buildCsv(rows) : buildJson(rows, o.extra);
  const blob = new Blob([text], { type: o.format === "csv" ? "text/csv;charset=utf-8" : "application/json" });
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `postsink-${(o.extra?.inbox_name as string | undefined)?.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "all"}-${stamp}.${o.format}`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return { count: rows.length, filename };
}

/** The inboxes' own settings for an "everything" export. No address, key, token or secret is ever included. */
export const inboxSummary = (i: Inbox) => ({ name: i.name, kind: i.kind, mode: i.mode, status: i.status, description: i.description, created_at: new Date(i.created_at).toISOString() });
