// The guided tour's state: read when the dashboard opens, written as guides are finished or skipped, or the tour is asked for again.

import { Hono } from "hono";
import type { Env } from "../../env";
import { getTour, saveTour } from "../../tour";
import { parseTour } from "../../../shared/tour";
import { err } from "./shared";

export const tour = new Hono<{ Bindings: Env }>();

tour.get("/tour", async (c) => c.json({ ok: true, tour: await getTour(c.env) }));

tour.put("/tour", async (c) => {
  const state = parseTour(await c.req.json().catch(() => null));
  if (!state) return err(c, 400, "validation", "Send on (true or false) and done (a list of guides).");
  await saveTour(c.env, state);
  return c.json({ ok: true, tour: state });
});
