// Loading one stored message ready to show or relay.

import type { Env } from "./env";
import { getInboxById } from "./inboxes";
import { receivedOf, viewRow, SOURCE_COLUMNS, type SourceRow } from "./view";
import { asSource, ownSources } from "./sources";
import type { RelayMessage } from "./relays";

type Row = SourceRow & { id: string; mapping_id: string; raw_gz: string | null; trashed_at: number | null; created_at: number; source_id: string | null; origin: string | null; country: string | null };

export async function loadForRelay(env: Env, id: string): Promise<(RelayMessage & { status: SourceRow["status"]; trashed: boolean }) | null> {
  const row = await env.DB.prepare(`SELECT id, mapping_id, raw_gz, trashed_at, created_at, source_id, origin, country, ${SOURCE_COLUMNS.join(", ")} FROM messages WHERE id = ?`).bind(id).first<Row>();
  const stored = row && (await getInboxById(env, row.mapping_id));
  if (!row || !stored) return null;
  const inbox = asSource(stored, row.source_id ? (await ownSources(env)).get(row.source_id) : null, row.auth_via);
  // Fetched before the view is made: if R2 can't hand the body over this throws, and nothing is sent.
  const received = await receivedOf(env, row);
  return { id: row.id, inbox, status: row.status, trashed: row.trashed_at !== null, view: await viewRow(env, row, inbox), received, at: row.created_at, isTest: !!row.is_test, origin: row.origin, country: row.country };
}
