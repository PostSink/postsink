// Notifications in the browser, and in PostSink added to a Home Screen or installed as an app: a new message, or a relay
// that failed for good. A browser that turns them on registers its Web Push subscription here with what it wants to hear
// about; webpush.ts sends. The same for one owner and, with an extension, for each account (`env.TENANT`).

import { Hono } from "hono";
import type { Env } from "./env";
import type { Happened } from "./extension";
import { clip } from "./destinations";
import { isPushEndpoint, isPushKeys, sendPush, vapidKey, type Notice, type Vapid } from "./webpush";

/** A browser that hasn't opened the dashboard for this long hears nothing more until it does. */
export const FORGET_AFTER_MS = 30 * 86_400_000;
/** The newest this many browsers of an account. Each costs a request, and Workers Free rations those. */
export const DEVICES = 5;

interface Row { endpoint: string; p256dh: string; auth: string; origin: string; new_messages: number; relay_failures: number; previews: number; muted: string }

const owner = (env: Env) => env.TENANT ?? "";

/** Who a message is from, for the first line of a notification: a name if it has one, else an address. */
const senderOf = (fields: [string, string][]) =>
  [/^(full[_ ]?)?name$/i, /^(e-?mail|from)$/i].map((re) => fields.find(([k, v]) => re.test(k) && v.trim())?.[1].trim()).find(Boolean);

export function notice(h: Happened, previews: boolean): Notice {
  const tag = `${h.kind}:${h.messageId}`;
  const url = `/mail${h.kind === "relay_failed" ? "/failed" : ""}?m=${encodeURIComponent(h.messageId)}`;
  if (h.kind === "relay_failed") {
    return { title: "Relay failed", body: previews ? clip(`${h.relay} didn't take “${h.subject}”`, 200) : "A message couldn't be sent on", tag, url };
  }
  if (!previews) return { title: "PostSink", body: "New message", tag, url };
  return { title: clip(senderOf(h.fields) ?? h.inbox.name, 80), body: clip(h.subject || h.inbox.name, 200), tag, url };
}

/** How a push service can reach whoever runs this: the `VAPID_SUBJECT` secret, or the dashboard's own address. */
const contact = (env: Env, origin: string) => env.VAPID_SUBJECT?.trim() || (origin.startsWith("https://") ? origin : "mailto:postsink@example.com");

async function send(env: Env, key: Vapid, row: Row, n: Notice): Promise<"sent" | "gone" | "failed"> {
  const result = await sendPush(key, row, n, contact(env, row.origin));
  if (result === "gone") await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(row.endpoint).run();
  return result;
}

/** A post is quiet when every category it is in is muted. One in no category isn't. */
const quiet = (h: Happened, muted: string[]): boolean => h.kind === "message" && !!h.categories?.length && h.categories.every((id) => muted.includes(id));

/** Sends what happened to the browsers that want to hear it. Never throws into relaying: `tell` catches it. */
export async function notifyBrowsers(env: Env, happened: Happened): Promise<void> {
  if (env.EXTENSION && (env.TENANT === undefined || (await env.EXTENSION.off?.(env, env.TENANT)))) return;
  const { results } = await env.DB.prepare(
    "SELECT endpoint, p256dh, auth, origin, new_messages, relay_failures, previews, muted FROM push_subscriptions WHERE user_id = ? AND seen_at > ? ORDER BY seen_at DESC LIMIT ?",
  ).bind(owner(env), Date.now() - FORGET_AFTER_MS, DEVICES).all<Row>();
  const wanting = results.filter((d) => (happened.kind === "message" ? d.new_messages : d.relay_failures) && !(JSON.parse(d.muted) as string[]).includes(happened.inbox.id) && !quiet(happened, JSON.parse(d.muted) as string[]));
  if (!wanting.length) return;
  const key = await vapidKey(env);
  await Promise.all(wanting.map((d) => send(env, key, d, notice(happened, !!d.previews))));
}

const invalid = { ok: false, error: { code: "invalid_request", message: "That isn't a browser's push subscription." } };

/** The endpoint named in a request body, if it is one of this account's browsers. */
async function mine(env: Env, body: { endpoint?: unknown } | null): Promise<Row | null> {
  if (!isPushEndpoint(body?.endpoint)) return null;
  return env.DB.prepare("SELECT endpoint, p256dh, auth, origin, new_messages, relay_failures, previews, muted FROM push_subscriptions WHERE endpoint = ? AND user_id = ?")
    .bind(body.endpoint, owner(env)).first<Row>();
}

/** `/api/admin/push`, behind the dashboard's sign-in. The browser keeps its choices, and sends them all each time. */
export const pushRoutes = new Hono<{ Bindings: Env }>()
  // The key a browser subscribes with.
  .get("/", async (c) => c.json({ ok: true, key: (await vapidKey(c.env)).publicKey }))
  .put("/", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown }; muted?: unknown; [k: string]: unknown } | null;
    const muted = body?.muted ?? [];
    if (!body || !isPushEndpoint(body.endpoint) || !isPushKeys(body.keys?.p256dh, body.keys?.auth) || !Array.isArray(muted) || muted.length > 200 || !muted.every((id) => typeof id === "string" && id.length <= 64)) {
      return c.json(invalid, 400);
    }
    const on = (key: string) => (body[key] === false ? 0 : 1);
    const user = owner(c.env);
    await c.env.DB.batch([
      // A subscription is one browser profile: signing in to another account there takes it along.
      c.env.DB.prepare(
        `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, origin, new_messages, relay_failures, previews, muted, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, origin = excluded.origin,
           new_messages = excluded.new_messages, relay_failures = excluded.relay_failures, previews = excluded.previews, muted = excluded.muted, seen_at = excluded.seen_at`,
      ).bind(body.endpoint, user, body.keys!.p256dh, body.keys!.auth, new URL(c.req.url).origin, on("new_messages"), on("relay_failures"), on("previews"), JSON.stringify(muted), Date.now()),
      c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ?1 AND endpoint NOT IN (SELECT endpoint FROM push_subscriptions WHERE user_id = ?1 ORDER BY seen_at DESC LIMIT ?2)").bind(user, DEVICES),
    ]);
    return c.json({ ok: true });
  })
  // Turning notifications off, or signing out, on this browser.
  .post("/forget", async (c) => {
    const row = await mine(c.env, await c.req.json().catch(() => null));
    if (row) await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(row.endpoint).run();
    return c.json({ ok: true });
  })
  .post("/test", async (c) => {
    const row = await mine(c.env, await c.req.json().catch(() => null));
    if (!row) return c.json({ ok: false, error: { code: "not_found", message: "Notifications aren't on in this browser." } }, 404);
    const result = await send(c.env, await vapidKey(c.env), row, { title: "PostSink", body: "Notifications work in this browser.", tag: "test", url: "/settings?tab=device" });
    if (result === "sent") return c.json({ ok: true });
    return c.json({ ok: false, error: { code: "push_failed", message: result === "gone" ? "This browser stopped taking notifications. Turn them on again." : "The browser's push service didn't take it. Try again in a minute." } }, 502);
  });
