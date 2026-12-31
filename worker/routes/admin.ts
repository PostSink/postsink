// The dashboard's API, under /api/admin. Each area has its own file in ./admin; this one puts them together, in an
// order that matters: the open sign-in routes, then the sign-in check, then the checks that an inbox or message
// addressed by id is the account's own, and only then every other route.

import { Hono, type Context } from "hono";
import type { Env } from "../env";
import { requireAdmin } from "../auth";
import { getInboxById } from "../inboxes";
import { err, ownMessageIds } from "./admin/shared";
import { password, session } from "./admin/session";
import { instance } from "./admin/instance";
import { emailRoutes } from "./admin/email";
import { resendRoutes } from "./admin/resend";
import { inboxes } from "./admin/inboxes";
import { addresses } from "./admin/addresses";
import { rulesRoutes } from "./admin/rules";
import { sources } from "./admin/sources";
import { keys } from "./admin/keys";
import { messages } from "./admin/messages";
import { analytics } from "./admin/analytics";
import { tour } from "./admin/tour";
import { agents } from "./admin/agents";

export const admin = new Hono<{ Bindings: Env }>();

admin.route("/", session);

// Everything below requires an authenticated admin. The open routes are matched whole: matching only the end of the
// path would let a request for some record called "setup" or "login" through unchecked.
const OPEN = /^(\/api\/admin)?\/(session|login|recover|setup|logout)$/;
admin.use("*", async (c, next) => {
  if (OPEN.test(new URL(c.req.url).pathname)) return next();
  return requireAdmin(c, next);
});

// An account that can only be looked at: everything that changes something is refused here, an extension's routes included.
const ALWAYS = /\/(logout|sign-out-everywhere)$/;
/** A key can be taken back whatever state the account is in. */
const revokesKey = (c: Context) => c.req.method === "DELETE" && /\/agent-keys\/[\w-]+$/.test(new URL(c.req.url).pathname);
admin.use("*", async (c, next) => {
  if (c.env.TENANT !== undefined && !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !ALWAYS.test(new URL(c.req.url).pathname) && !revokesKey(c) && !c.env.EXTENSION?.staysOpen?.includes(new URL(c.req.url).pathname)) {
    const why = await c.env.EXTENSION?.readOnly?.(c.env, c.env.TENANT);
    if (why) return err(c, 403, "read_only", why);
  }
  await next();
});

// With accounts: someone else's inbox or message answers exactly like one that doesn't exist.
admin.use("/inboxes/:id/*", async (c, next) => {
  if (c.env.TENANT !== undefined && !(await getInboxById(c.env, c.req.param("id") ?? ""))) return err(c, 404, "not_found", "Category not found");
  await next();
});
admin.use("/messages/:id/*", async (c, next) => {
  const id = c.req.param("id") ?? "";
  // Reading one message looks for it among the account's own by itself; asking first would only make opening it slower.
  if (c.req.method === "GET" && new URL(c.req.url).pathname.endsWith(`/messages/${id}`)) return next();
  if (c.env.TENANT !== undefined && id !== "bulk" && id !== "read-all" && (await ownMessageIds(c.env, [id])).length === 0) return err(c, 404, "not_found", "Message not found");
  await next();
});

for (const area of [password, instance, emailRoutes, resendRoutes, inboxes, sources, addresses, rulesRoutes, keys, messages, analytics, tour, agents]) admin.route("/", area);
