// The keys AI agents set the inbox up with (../../agent-keys.ts).

import { Hono } from "hono";
import type { Env } from "../../env";
import { MAX_AGENT_KEYS, createAgentKey, listAgentKeys, revokeAgentKey } from "../../agent-keys";
import { err } from "./shared";

export const agents = new Hono<{ Bindings: Env }>();

agents.get("/agent-keys", async (c) => c.json({ ok: true, keys: await listAgentKeys(c.env) }));

agents.post("/agent-keys", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
  const name = (typeof body?.name === "string" && body.name.trim().slice(0, 60)) || "Agent key";
  const key = await createAgentKey(c.env, name);
  return key ? c.json({ ok: true, agent_key: key }, 201) : err(c, 400, "too_many_keys", `Revoke an unused key first (max ${MAX_AGENT_KEYS}).`);
});

agents.delete("/agent-keys/:keyId", async (c) => ((await revokeAgentKey(c.env, c.req.param("keyId"))) ? c.json({ ok: true }) : err(c, 404, "not_found", "Key not found")));
