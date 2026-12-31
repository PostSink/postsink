import { Hono } from "hono";
import type { Env } from "./env";
import type { Extension } from "./extension";
import { admin } from "./routes/admin";
import { ingest } from "./routes/ingest";
import { readApi } from "./routes/read";
import { mcp } from "./routes/mcp";
import { maybeRunMaintenance } from "./maintenance";
import { sweepRelays } from "./sweep";
import { takeRetries } from "./relay-queue";
import { emptyTrash } from "./bodies";
import { ensureSchema } from "./schema";
import { plainHttp, withHsts } from "./transport";
import { pushRoutes } from "./push";
import { ShardBusyError, ShardMissingError, eachShard } from "./shards";
import { advanceMoves } from "./shard-move";

export function createApp(extension?: Extension): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("Referrer-Policy", "no-referrer");
    // Except a source's icon, which says itself how long it may be kept.
    if (new URL(c.req.url).pathname.startsWith("/api/") && !c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "no-store");
  });

  app.route("/api/admin", admin);
  app.route("/v1", ingest);
  app.route("/v1/inbox", readApi);
  app.route("/v1/mcp", mcp);
  // Browser notifications, for the owner or each account. Behind the admin sign-in, like everything under `/api/admin`.
  app.route("/api/admin/push", pushRoutes);
  extension?.routes?.(app);

  app.get("/v1/health", (c) => c.json({ ok: true }));
  app.notFound((c) => c.json({ ok: false, error: { code: "not_found", message: "Not found" } }, 404));
  app.onError((e, c) => {
    // An account being switched to another shard for longer than a request waits (shards.ts): rare, and over in seconds.
    if (e instanceof ShardBusyError) return c.json({ ok: false, error: { code: "moving", message: e.message } }, 503, { "Retry-After": "5" });
    if (e instanceof ShardMissingError) console.error("shard missing", e.message);
    console.error("unhandled", e);
    return c.json({ ok: false, error: { code: "internal", message: "Internal error" } }, 500);
  });
  return app;
}

// `assets.run_worker_first` is `true` (the array form needs a newer Wrangler than the Deploy to
// Cloudflare flow parses), so every request lands here: API paths go to Hono, the rest to the SPA.
function isApiPath(pathname: string): boolean {
  return pathname.startsWith("/api/") || pathname.startsWith("/v1/");
}

/**
 * An inbox's short address, `/inbox/<id>` (address.ts), as the ingest path it stands for; null for any other path. It is the
 * same request as one to `/v1/in/<id>`, so origins, Turnstile, the honeypot, rules, rate and flood limits and relays all apply alike.
 */
export function inboxPath(pathname: string): string | null {
  const m = /^\/inbox\/([\w.-]{1,64})\/?$/.exec(pathname);
  return m ? `/v1/in/${m[1]}` : null;
}

/** The posting address on the ingest host, as the ordinary ingest path; null for anything that host doesn't serve. */
export function ingestPath(pathname: string): string | null {
  const inbox = inboxPath(pathname);
  if (inbox) return inbox;
  const short = /^\/([\w.-]{1,64})\/?$/.exec(pathname);
  if (short) return `/v1/in/${short[1]}`;
  const long = /^(\/v1\/(?:in|send)\/[\w.-]{1,64})\/?$/.exec(pathname);
  if (long) return long[1];
  return pathname === "/v1/health" ? pathname : null;
}

const notHere = () => Response.json({ ok: false, error: { code: "not_found", message: "This address only takes messages posted to an inbox." } }, { status: 404 });

export function createWorker(extension?: Extension) {
  const app = createApp(extension);
  const extended = (env: Env): Env => (extension ? { ...env, EXTENSION: extension } : env);

  async function serve(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // The ingest host is for posting to inboxes and nothing else: no dashboard, no hosted pages, no reading messages.
    if (env.INGEST_HOST && url.hostname === env.INGEST_HOST.toLowerCase()) {
      const path = ingestPath(url.pathname);
      if (!path) return notHere();
      if (path !== url.pathname) {
        url.pathname = path;
        request = new Request(url, request);
      }
    } else if (inboxPath(url.pathname)) {
      // An inbox's short address on the dashboard's host: handled as its `/v1/in/` address, ahead of the dashboard's pages.
      url.pathname = inboxPath(url.pathname)!;
      request = new Request(url, request);
    } else if (/^\/\.well-known\/(oauth-|openid-)/.test(url.pathname)) {
      // An agent whose key is refused looks here for a way to sign in. There is none, and the dashboard's page isn't an answer.
      return Response.json({ ok: false, error: { code: "not_found", message: "Not found" } }, { status: 404 });
    } else if (!isApiPath(url.pathname)) return extension?.page ? extension.page(request, extended(env)) : env.ASSETS.fetch(request);
    try {
      await ensureSchema(extended(env));
    } catch (e) {
      console.error("schema setup failed", e);
      return Response.json({ ok: false, error: { code: "database_unavailable", message: "The database is not ready. Check the D1 binding named DB." } }, { status: 503 });
    }
    return app.fetch(request, extended(env), ctx);
  }

  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext) {
      // Plain http only on your own network (transport.ts).
      const refused = plainHttp(request);
      if (refused) return refused;
      return withHsts(request, await serve(request, env, ctx));
    },
    // Every minute: the relay retries that have come due, and (a couple of times a day) the retention clean-up. With shards, the
    // retries and R2 clean-up run on each one, and a move between shards takes its next step (shard-move.ts).
    async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
      const mine = extended(env);
      await ensureSchema(mine);
      ctx.waitUntil(eachShard(mine, sweepRelays));
      ctx.waitUntil(maybeRunMaintenance(mine));
      ctx.waitUntil(eachShard(mine, emptyTrash));
      ctx.waitUntil(advanceMoves(mine).catch((e) => console.error("moving an account between shards failed", e)));
    },
    // The relay queue, if there is one (relay-queue.ts): retries that have come due.
    async queue(batch: MessageBatch<unknown>, env: Env) {
      const mine = extended(env);
      await ensureSchema(mine);
      await takeRetries(batch, mine);
    },
  } satisfies ExportedHandler<Env>;
}
