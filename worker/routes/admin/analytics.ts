// Insights.

import { notHeld } from "./../../spam-status";
import { Hono } from "hono";
import type { Env } from "../../env";
import type { Analytics, AnalyticsPoint, MessageRecord, RelayHealth } from "../../../shared/types";
import { ownedBy, ownedMessages } from "../../inboxes";
import { agentCounts, heatmapOf, percentile } from "../../insights";
import { emailStateSql } from "../../relay-state";
import { DAY } from "./shared";

export const analytics = new Hono<{ Bindings: Env }>();

analytics.get("/analytics", async (c) => {
  const range = c.req.query("range") ?? "7d";
  const inboxId = c.req.query("inbox") || null;
  const category = c.req.query("category") || null;
  const spans: Record<string, number> = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 };
  const days = spans[range] ?? 7;
  const granularity: "hour" | "day" = days === 1 ? "hour" : "day";
  const since = Date.now() - days * DAY;
  const theirs = ownedMessages(c.env);
  const mine = ownedBy(c.env, "mp.user_id");
  // Held messages (past an account's allowance) aren't counted until they are released.
  const mw = ` AND ${theirs.sql}${inboxId ? " AND mapping_id = ?" : ""}${category ? " AND messages.id IN (SELECT message_id FROM message_categories WHERE category_id = ?)" : ""} AND ${notHeld("messages")}`;
  const mArgs = [...theirs.args, ...(inboxId ? [inboxId] : []), ...(category ? [category] : [])];

  const fmt = granularity === "hour" ? "%Y-%m-%dT%H:00" : "%Y-%m-%d";
  const before = since - days * DAY;
  /** What came in over a stretch: how many, from how many visitors, and how many of those messages named one. */
  const period = async (from: number, to: number) => {
    const r = await c.env.DB.prepare(
      `SELECT COUNT(*) AS total, SUM(status = 'received') AS received, SUM(status <> 'received') AS blocked,
         COUNT(DISTINCT visitor_hash) AS visitors, COUNT(visitor_hash) AS with_visitor
       FROM messages WHERE created_at >= ? AND created_at < ?${mw}`,
    ).bind(from, to, ...mArgs).first<{ total: number; received: number | null; blocked: number | null; visitors: number; with_visitor: number }>();
    return { total: r?.total ?? 0, received: r?.received ?? 0, blocked: r?.blocked ?? 0, visitors: r?.visitors ?? 0, with_visitor: r?.with_visitor ?? 0 };
  };
  /** Sends to destinations (and the email relay) of messages that arrived in a stretch. */
  const sends = async (from: number, to: number) => {
    const r = await c.env.DB.prepare(
      `SELECT SUM(j.state = 'sent') AS sent, SUM(j.state = 'failed') AS failed, COUNT(*) AS total FROM relay_jobs j JOIN messages ON messages.id = j.message_id
       WHERE messages.created_at >= ? AND messages.created_at < ?${mw}`,
    ).bind(from, to, ...mArgs).first<{ sent: number | null; failed: number | null; total: number }>();
    return { sent: r?.sent ?? 0, failed: r?.failed ?? 0, total: r?.total ?? 0 };
  };
  const speeds = (from: number, to: number) =>
    c.env.DB.prepare(`SELECT MIN(duration_ms, 10000) AS d, COUNT(*) AS n FROM messages WHERE created_at >= ? AND created_at < ? AND duration_ms IS NOT NULL${mw} GROUP BY d`)
      .bind(from, to, ...mArgs).all<{ d: number; n: number }>();
  const now = Date.now() + 1;
  const [seriesRows, byInbox, origins, countries, errors, cur, prev, curSends, prevSends, curSpeeds, prevSpeeds, health, failures, heat, formats, auths, agents, trash, inboxSends, byCategory, bySource] = await Promise.all([
    c.env.DB.prepare(`SELECT strftime('${fmt}', created_at/1000, 'unixepoch') AS bucket, status, COUNT(*) AS n,
         SUM(${emailStateSql("messages")} = 'sent') AS forwarded, SUM(${emailStateSql("messages")} = 'failed') AS forward_failed
       FROM messages WHERE created_at >= ?${mw} GROUP BY bucket, status`)
      .bind(since, ...mArgs).all<{ bucket: string; status: MessageRecord["status"]; n: number; forwarded: number | null; forward_failed: number | null }>(),
    c.env.DB.prepare(
      `SELECT mp.id AS inbox_id, mp.name, mp.slug,
         SUM(m.status='received') AS received, SUM(m.status='filtered') AS filtered, SUM(m.status='honeypot') AS honeypot
       FROM mappings mp LEFT JOIN messages m ON m.mapping_id = mp.id AND m.created_at >= ? AND ${notHeld("m")}
       WHERE ${mine.sql}${inboxId ? " AND mp.id = ?" : ""} GROUP BY mp.id ORDER BY (COUNT(m.id)) DESC LIMIT 50`,
    ).bind(since, ...mine.args, ...(inboxId ? [inboxId] : [])).all<Analytics["by_inbox"][number]>(),
    c.env.DB.prepare(`SELECT origin, COUNT(*) AS count FROM messages WHERE created_at >= ? AND origin IS NOT NULL${mw} GROUP BY origin ORDER BY count DESC LIMIT 8`)
      .bind(since, ...mArgs).all<{ origin: string; count: number }>(),
    c.env.DB.prepare(`SELECT country, COUNT(*) AS count FROM messages WHERE created_at >= ? AND country IS NOT NULL${mw} GROUP BY country ORDER BY count DESC LIMIT 8`)
      .bind(since, ...mArgs).all<{ country: string; count: number }>(),
    c.env.DB.prepare(`SELECT code, COUNT(*) AS count FROM (
        SELECT COALESCE(error_code, forward_error_code, (SELECT error_code FROM relay_jobs j WHERE j.message_id = messages.id AND j.relay_id = 'email' AND j.state = 'failed')) AS code
        FROM messages WHERE created_at >= ?${mw}
      ) WHERE code IS NOT NULL GROUP BY code ORDER BY count DESC LIMIT 8`)
      .bind(since, ...mArgs).all<{ code: string; count: number }>(),
    period(since, now), period(before, since), sends(since, now), sends(before, since), speeds(since, now), speeds(before, since),
    c.env.DB.prepare(
      `SELECT j.relay_id AS relay_id, MAX(j.type) AS type, MAX(j.name) AS name, SUM(j.state = 'sent') AS sent, SUM(j.state = 'failed') AS failed,
         SUM(j.state IN ('pending', 'held')) AS waiting
       FROM relay_jobs j JOIN messages ON messages.id = j.message_id WHERE messages.created_at >= ?${mw} GROUP BY j.relay_id ORDER BY COUNT(*) DESC LIMIT 12`,
    ).bind(since, ...mArgs).all<RelayHealth>(),
    c.env.DB.prepare(
      `SELECT COALESCE(j.error_code, 'relay_failed') AS code, j.relay_id AS relay_id, MAX(j.type) AS type, MAX(j.name) AS name, COUNT(*) AS count
       FROM relay_jobs j JOIN messages ON messages.id = j.message_id WHERE j.state = 'failed' AND messages.created_at >= ?${mw}
       GROUP BY code, j.relay_id ORDER BY count DESC LIMIT 5`,
    ).bind(since, ...mArgs).all<Analytics["relay_failures"][number]>(),
    c.env.DB.prepare(
      `SELECT CAST(strftime('%w', created_at / 1000, 'unixepoch') AS INTEGER) AS dow, CAST(strftime('%H', created_at / 1000, 'unixepoch') AS INTEGER) AS hr, COUNT(*) AS n
       FROM messages WHERE created_at >= ?${mw} GROUP BY dow, hr`,
    ).bind(since, ...mArgs).all<{ dow: number; hr: number; n: number }>(),
    // A message stored before the format was recorded is told by its inbox, as the message list does.
    c.env.DB.prepare(
      `SELECT CASE WHEN content_type IN ('json', 'form', 'text') THEN content_type
                   WHEN (SELECT kind FROM mappings WHERE id = messages.mapping_id) = 'form' THEN 'form' ELSE 'json' END AS format,
         COUNT(*) AS count, AVG(body_size) AS avg_size
       FROM messages WHERE created_at >= ? AND status = 'received'${mw} GROUP BY format`,
    ).bind(since, ...mArgs).all<Analytics["formats"][number]>(),
    c.env.DB.prepare(`SELECT auth_via AS via, COUNT(*) AS count FROM messages WHERE created_at >= ? AND auth_via IS NOT NULL${mw} GROUP BY auth_via ORDER BY count DESC`)
      .bind(since, ...mArgs).all<{ via: string; count: number }>(),
    c.env.DB.prepare(`SELECT user_agent, COUNT(*) AS n FROM messages WHERE created_at >= ? AND user_agent IS NOT NULL${mw} GROUP BY user_agent ORDER BY n DESC LIMIT 300`)
      .bind(since, ...mArgs).all<{ user_agent: string; n: number }>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM messages WHERE trashed_at IS NOT NULL${mw} LIMIT 10000)`).bind(...mArgs).first<{ n: number }>(),
    c.env.DB.prepare(
      `SELECT messages.mapping_id AS id, SUM(j.state = 'sent') AS sent, COUNT(*) AS total FROM relay_jobs j JOIN messages ON messages.id = j.message_id
       WHERE messages.created_at >= ?${mw} GROUP BY messages.mapping_id`,
    ).bind(since, ...mArgs).all<{ id: string; sent: number | null; total: number }>(),
    c.env.DB.prepare(
      `SELECT c.id, c.name, c.color, COUNT(*) AS count FROM message_categories mc JOIN categories c ON c.id = mc.category_id JOIN messages ON messages.id = mc.message_id
       WHERE mc.at >= ? AND messages.status = 'received'${mw} GROUP BY c.id ORDER BY count DESC LIMIT 20`,
    ).bind(since, ...mArgs).all<Analytics["by_category"][number]>(),
    c.env.DB.prepare(
      `SELECT s.id, s.name, s.type, SUM(messages.status = 'received') AS received, SUM(messages.status <> 'received') AS blocked FROM messages JOIN sources s ON s.id = messages.source_id
       WHERE messages.created_at >= ?${mw} GROUP BY s.id ORDER BY COUNT(*) DESC LIMIT 20`,
    ).bind(since, ...mArgs).all<Analytics["by_source"][number]>(),
  ]);
  const sentBy = new Map(inboxSends.results.map((r) => [r.id, r]));

  // Fill gaps so charts have a continuous axis.
  const map = new Map<string, AnalyticsPoint>();
  const step = granularity === "hour" ? 3600_000 : DAY;
  const buckets = granularity === "hour" ? 24 : days;
  const end = new Date();
  for (let i = buckets; i >= 0; i--) {
    const d = new Date(end.getTime() - i * step);
    const key = granularity === "hour" ? d.toISOString().slice(0, 13) + ":00" : d.toISOString().slice(0, 10);
    map.set(key, { bucket: key, received: 0, filtered: 0, honeypot: 0, forwarded: 0 });
  }
  const totals: Analytics["totals"] = { total: 0, received: 0, filtered: 0, honeypot: 0, forwarded: 0, forward_failed: 0 };
  for (const r of seriesRows.results) {
    const p = map.get(r.bucket) ?? { bucket: r.bucket, received: 0, filtered: 0, honeypot: 0, forwarded: 0 };
    p[r.status] = r.n;
    p.forwarded += r.forwarded ?? 0;
    map.set(r.bucket, p);
    totals.total += r.n;
    totals[r.status] += r.n;
    totals.forwarded += r.forwarded ?? 0;
    totals.forward_failed += r.forward_failed ?? 0;
  }
  const out: Analytics = {
    range,
    granularity,
    totals,
    series: [...map.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
    by_inbox: byInbox.results.map((r) => ({ ...r, received: r.received ?? 0, filtered: r.filtered ?? 0, honeypot: r.honeypot ?? 0, relay_sent: sentBy.get(r.inbox_id)?.sent ?? 0, relay_total: sentBy.get(r.inbox_id)?.total ?? 0 })),
    by_category: byCategory.results,
    by_source: bySource.results,
    top_origins: origins.results,
    top_countries: countries.results,
    errors: errors.results,
    previous: { total: prev.total, received: prev.received, blocked: prev.blocked, visitors: prev.visitors, relay_sent: prevSends.sent, relay_total: prevSends.total, p95_ms: percentile(prevSpeeds.results, 0.95) },
    visitors: { unique: cur.visitors, messages: cur.with_visitor },
    latency: { p50_ms: percentile(curSpeeds.results, 0.5), p95_ms: percentile(curSpeeds.results, 0.95) },
    relays: { sent: curSends.sent, failed: curSends.failed, waiting: curSends.total - curSends.sent - curSends.failed },
    relay_health: health.results.map((r) => ({ ...r, sent: r.sent ?? 0, failed: r.failed ?? 0, waiting: r.waiting ?? 0 })),
    relay_failures: failures.results,
    heatmap: heatmapOf(heat.results),
    formats: formats.results.map((r) => ({ ...r, avg_size: r.avg_size === null ? null : Math.round(r.avg_size) })),
    auth: auths.results,
    agents: agentCounts(agents.results),
    trash: trash?.n ?? 0,
  };
  return c.json({ ok: true, analytics: out });
});
