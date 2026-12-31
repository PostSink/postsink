// Keys for AI agents: each lets a program set up the account's inbox over MCP (routes/mcp.ts), and nothing else. They are made
// and revoked in the dashboard only.
//
// A request with one says nothing about whose it is but the key, so the table is only ever used in the main database (shards.ts);
// a shard's copy stays empty. `account_id` is '' without accounts.

import type { Env } from "./env";
import type { AgentKey } from "../shared/types";
import { randomToken, sha256Hex, uuid } from "./crypto";
import { KEY_SEEN_EVERY_MS, tenantFor } from "./inboxes";
import { mainDb } from "./shards";

export const MAX_AGENT_KEYS = 10;
const FORM = /^psa_[\w-]{20,100}$/;

const owner = (env: Env): string => tenantFor(env) ?? "";

export async function listAgentKeys(env: Env): Promise<AgentKey[]> {
  return (await mainDb(env).prepare("SELECT id, name, prefix, created_at, last_used_at FROM agent_keys WHERE account_id = ? ORDER BY created_at DESC, rowid DESC").bind(owner(env)).all<AgentKey>()).results;
}

/** The new key, which is shown once; null when there are as many as there may be. */
export async function createAgentKey(env: Env, name: string): Promise<string | null> {
  const key = `psa_${randomToken(32)}`;
  const made = await mainDb(env).prepare(
    `INSERT INTO agent_keys (id, account_id, name, prefix, key_hash, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT COUNT(*) FROM agent_keys WHERE account_id = ?2) < ?7`,
  ).bind(uuid(), owner(env), name, key.slice(0, 10), await sha256Hex(key), Date.now(), MAX_AGENT_KEYS).run();
  return made.meta.changes ? key : null;
}

export async function revokeAgentKey(env: Env, id: string): Promise<boolean> {
  return (await mainDb(env).prepare("DELETE FROM agent_keys WHERE id = ? AND account_id = ?").bind(id, owner(env)).run()).meta.changes > 0;
}

/**
 * Takes back every key of an account ('' without accounts). Whoever got in for a moment could have made one, so what locks them out
 * (a new password, signing out everywhere) has to end the keys along with the sessions.
 */
export async function revokeAllAgentKeys(env: Env, accountId: string): Promise<void> {
  await mainDb(env).prepare("DELETE FROM agent_keys WHERE account_id = ?").bind(accountId).run();
}

export interface FoundKey { id: string; account_id: string; last_used_at: number | null }

/** Whose key this is, or null when it is nobody's. */
export async function findAgentKey(env: Env, key: string): Promise<FoundKey | null> {
  if (!FORM.test(key)) return null;
  const row = await mainDb(env).prepare("SELECT id, account_id, last_used_at FROM agent_keys WHERE key_hash = ?").bind(await sha256Hex(key)).first<FoundKey>();
  // A key from before there were accounts, or from when there were, belongs to nobody now.
  return row && !!row.account_id === !!env.EXTENSION ? row : null;
}

/** The write that records the key as used just now, or null when what's recorded is recent enough. */
export function agentKeySeen(env: Env, key: FoundKey): D1PreparedStatement | null {
  const now = Date.now();
  if (key.last_used_at !== null && now - key.last_used_at < KEY_SEEN_EVERY_MS) return null;
  return mainDb(env).prepare("UPDATE agent_keys SET last_used_at = ? WHERE id = ?").bind(now, key.id);
}
