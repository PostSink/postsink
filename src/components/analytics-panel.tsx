import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Sparkline } from "@/components/sparkline";
import { useTween } from "@/hooks/use-tween";
import { BusiestTimes, Formats, RankCard, RelayHealth, authRows, blockRows } from "@/components/insights-cards";
import { countLabel, timeAgo, useAnalytics, useInboxes } from "@/lib/api";
import { pathFor } from "@/lib/scope";
import { cn } from "@/lib/utils";
import type { Analytics } from "@shared/types";

const config = {
  received: { label: "Received", color: "var(--chart-1)" },
  filtered: { label: "Filtered", color: "var(--chart-2)" },
  honeypot: { label: "Spam trap", color: "var(--chart-3)" },
} satisfies ChartConfig;
const KEYS = ["received", "filtered", "honeypot"] as const;
const FILL = { received: 0.24, filtered: 0.3, honeypot: 0.34 };

export const RANGES = [["24h", "24 h"], ["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"]] as const;
export type Range = (typeof RANGES)[number][0];

function tickLabel(bucket: string, granularity: "hour" | "day") {
  if (granularity === "hour") return bucket.slice(11, 16);
  const d = new Date(bucket + "T00:00:00Z");
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

type Change = { text: string; tone: "ok" | "bad" | "flat"; up: boolean } | null;

/** How a figure moved against the period before. `better` says which direction is good; null for a figure that is neither.
 *  `points` is for a figure that is itself a percentage: the change is then in percentage points. */
function change(now: number, before: number, better: "up" | "down" | null, points = false): Change {
  if (!points && before === 0) return null;
  const d = points ? now - before : ((now - before) / before) * 100;
  const unit = points ? " pt" : "%";
  if (Math.abs(d) < 0.05) return { text: `0.0${unit}`, tone: "flat", up: true };
  const up = d > 0;
  return { text: `${Math.abs(d).toFixed(1)}${unit}`, tone: better === null ? "flat" : (up ? "up" : "down") === better ? "ok" : "bad", up };
}

function Stat({ label, value, format, hint, spark, color, order, delta }: {
  label: string; value: number; format?: (n: number) => string; hint: string; spark?: number[]; color: string; order: number; delta?: Change;
}) {
  const shown = useTween(value);
  return (
    <Card className="rise lift min-w-0 [--card-spacing:--spacing(4.5)]" style={{ animationDelay: `${order * 60}ms` }}>
      <CardContent>
        <div className="text-[13px] text-muted-foreground">{label}</div>
        <div className="mt-2 flex flex-wrap items-end justify-between gap-x-2 gap-y-1.5">
          <div className="text-[28px] leading-none font-semibold tracking-[-0.03em] whitespace-nowrap tabular-nums">{format ? format(shown) : Math.round(shown).toLocaleString()}</div>
          {spark && <span className="hidden sm:block"><Sparkline values={spark} color={color} width={60} /></span>}
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          {delta && (
            <span className={cn("inline-flex h-5 items-center gap-0.5 rounded-full px-1.5 text-xs font-medium", delta.tone === "ok" ? "bg-ok/10 text-ok" : delta.tone === "bad" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>
              {delta.up ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}{delta.text}
            </span>
          )}
          <span className="text-xs text-muted-foreground">{hint}</span>
        </div>
      </CardContent>
    </Card>
  );
}

function Swatch({ color }: { color: string }) {
  return <span className="size-2.5 rounded-[3px]" style={{ background: color }} />;
}

function OverTime({ a }: { a: Analytics }) {
  const [table, setTable] = useState(false);
  return (
    <Card className="rise [--card-spacing:--spacing(5)]" style={{ animationDelay: "240ms" }}>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <CardTitle className="font-semibold">Submissions over time</CardTitle>
          <CardDescription className="mt-0.5 text-xs">UTC · {a.granularity === "hour" ? "per hour" : "per day"}</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
          {KEYS.map((k) => (
            <span key={k} className="flex items-center gap-1.5">
              <Swatch color={config[k].color} />
              <span className="text-muted-foreground">{config[k].label}</span>
              <span className="font-semibold tabular-nums">{a.totals[k].toLocaleString()}</span>
            </span>
          ))}
          <Button variant="outline" onClick={() => setTable(!table)}>{table ? "Show chart" : "Show table"}</Button>
        </div>
      </CardHeader>
      <CardContent>
        {table ? (
          <div className="rise max-h-64 overflow-auto [&_[data-slot=table-container]]:overflow-visible">
            <Table className="tabular-nums">
              <TableHeader className="sticky top-0 bg-card">
                <TableRow><TableHead className="w-2/5">When</TableHead>{KEYS.map((k) => <TableHead key={k} className="text-right">{config[k].label}</TableHead>)}</TableRow>
              </TableHeader>
              <TableBody>
                {a.series.map((p) => (
                  <TableRow key={p.bucket}><TableCell>{tickLabel(p.bucket, a.granularity)}</TableCell>{KEYS.map((k) => <TableCell key={k} className="text-right">{p[k]}</TableCell>)}</TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <ChartContainer config={config} className="rise h-64 w-full">
            <AreaChart data={a.series} margin={{ left: 0, right: 4, top: 8 }} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="bucket" tickLine={false} axisLine={false} tickMargin={8} minTickGap={32} tickFormatter={(b) => tickLabel(b, a.granularity)} />
              <YAxis allowDecimals={false} tickCount={3} tickLine={false} axisLine={false} width={32} />
              <ChartTooltip cursor={{ stroke: "var(--foreground)", strokeWidth: 1 }} content={<ChartTooltipContent indicator="dot" labelFormatter={(_, items) => tickLabel(String(items[0]?.payload?.bucket ?? ""), a.granularity)} />} />
              {KEYS.map((k) => (
                <Area key={k} dataKey={k} type="linear" stackId="1" stroke={`var(--color-${k})`} strokeWidth={2} fill={`var(--color-${k})`} fillOpacity={FILL[k]} animationDuration={700} animationEasing="ease-out" />
              ))}
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}

const rate = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : "—");
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

/** Each inbox's numbers side by side. A row opens that inbox's own Insights. */
function ByInbox({ rows }: { rows: Analytics["by_inbox"] }) {
  const { data } = useInboxes();
  const live = new Map((data?.inboxes ?? []).map((i) => [i.id, i.stats]));
  const lines = rows.map((r) => {
    const total = r.received + r.filtered + r.honeypot;
    const stats = live.get(r.inbox_id);
    return { r, total, accepted: rate(r.received, total), blocked: rate(r.filtered + r.honeypot, total), relays: rate(r.relay_sent, r.relay_total), unread: stats ? countLabel(stats.unread) : "—", last: stats?.last_at ? timeAgo(stats.last_at) : "never" };
  });
  const badge = (name: string) => <span className="grid size-7 shrink-0 place-items-center rounded-lg text-[13px] font-bold" style={{ background: `oklch(0.92 0.05 ${hue(name)})`, color: `oklch(0.38 0.1 ${hue(name)})` }}>{name.slice(0, 1).toUpperCase()}</span>;
  return (
    <Card className="rise [--card-spacing:--spacing(5)]" style={{ animationDelay: "480ms" }}>
      <CardHeader>
        <CardTitle className="font-semibold">By category</CardTitle>
        <CardDescription className="mt-0.5 text-xs">Busiest first. Pick a category to see only its numbers.</CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        {lines.every((l) => l.total === 0) ? <p className="py-8 text-center text-sm text-muted-foreground">No submissions in this period.</p> : (
          <>
            <Table className="hidden tabular-nums md:table">
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Category</TableHead>
                  {["Submissions", "Accepted", "Blocked", "Relays sent", "Unread"].map((h) => <TableHead key={h} className="text-right">{h}</TableHead>)}
                  <TableHead className="pr-5 text-right">Last message</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map(({ r, total, accepted, blocked, relays, unread, last }) => (
                  <TableRow key={r.inbox_id}>
                    <TableCell className="pl-5"><Link to={pathFor("insights", r.inbox_id)} className="flex items-center gap-2.5 font-semibold outline-none hover:underline focus-visible:underline">{badge(r.name)}<span className="truncate">{r.name}</span></Link></TableCell>
                    <TableCell className="text-right">{total.toLocaleString()}</TableCell>
                    <TableCell className="text-right">{accepted}</TableCell>
                    <TableCell className="text-right">{blocked}</TableCell>
                    <TableCell className="text-right">{relays}</TableCell>
                    <TableCell className="text-right">{unread}</TableCell>
                    <TableCell className="pr-5 text-right text-muted-foreground">{last}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <ul className="md:hidden">
              {lines.map(({ r, total, accepted, blocked, relays, unread, last }) => (
                <li key={r.inbox_id} className="border-t first:border-t-0">
                  <Link to={pathFor("insights", r.inbox_id)} className="flex gap-3 px-5 py-3 outline-none focus-visible:bg-muted">
                    <span className="mt-0.5">{badge(r.name)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex justify-between gap-2"><strong className="truncate">{r.name}</strong><strong className="tabular-nums">{total.toLocaleString()}</strong></span>
                      <span className="block text-xs text-muted-foreground tabular-nums">{accepted} accepted · {blocked} blocked · {relays} relays sent</span>
                      <span className="block text-xs text-muted-foreground">{unread} unread · last {last}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** What needs a look right now, whatever the period: the same counts as the sidebar, one tap from the list. */
function RightNow({ inboxId, trash }: { inboxId?: string; trash: number }) {
  const { data } = useInboxes();
  const mine = (data?.inboxes ?? []).filter((i) => !inboxId || i.id === inboxId);
  if (!data) return null;
  const sum = (pick: (s: (typeof mine)[number]["stats"]) => number) => mine.reduce((total, i) => total + pick(i.stats), 0);
  const items = [
    { n: sum((s) => s.unread), label: "unread", to: pathFor("messages", inboxId), bad: false },
    { n: sum((s) => s.relay_failed), label: "relay failed", to: pathFor("failed", inboxId), bad: true },
    { n: sum((s) => s.spam), label: "in Spam", to: pathFor("spam", inboxId), bad: false },
    { n: trash, label: "in Trash", to: pathFor("trash", inboxId), bad: false },
  ];
  return (
    <section aria-label="Needs attention now" className="rise flex flex-wrap items-center gap-2">
      <span className="mr-1 text-[13px] text-muted-foreground">Right now</span>
      {items.map((i) => (
        <Link key={i.label} to={i.to} className={cn("flex min-h-11 items-center gap-2.5 rounded-xl border bg-card px-3.5 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50", i.bad && i.n > 0 && "border-destructive/40 bg-destructive/5 hover:bg-destructive/10")}>
          <strong className="text-base font-semibold tabular-nums">{countLabel(i.n)}</strong>
          <span className="text-sm">{i.label}</span>
          <ChevronRight className="size-3.5 text-muted-foreground" />
        </Link>
      ))}
    </section>
  );
}

export function AnalyticsPanel({ range, inboxId }: { range: Range; inboxId?: string }) {
  const { data } = useAnalytics(range, inboxId);
  const a = data?.analytics;

  if (!a) {
    return <div className="space-y-5"><div className="grid grid-cols-2 gap-3 lg:grid-cols-6 lg:gap-4">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-32 rounded-[14px]" />)}</div><Skeleton className="h-80 rounded-[14px]" /></div>;
  }

  const t = a.totals;
  const p = a.previous;
  const each = (of: (p: Analytics["series"][number]) => number) => a.series.map(of);
  const blocked = t.filtered + t.honeypot;
  const accepted = t.total ? (t.received / t.total) * 100 : 0;
  const acceptedBefore = p.total ? (p.received / p.total) * 100 : null;
  const sends = a.relays.sent + a.relays.failed + a.relays.waiting;
  const sentRate = sends ? (a.relays.sent / sends) * 100 : 0;
  const sentBefore = p.relay_total ? (p.relay_sent / p.relay_total) * 100 : null;
  const perVisitor = a.visitors.unique ? a.visitors.messages / a.visitors.unique : 0;
  const pct1 = (n: number) => `${n.toFixed(1)}%`;
  const ms = (n: number) => `${Math.round(n).toLocaleString()} ms`;
  const days = RANGES.find((r) => r[0] === range)?.[1];
  return (
    <div className="space-y-5">
      <RightNow inboxId={inboxId} trash={a.trash} />

      <section aria-label="Totals" className="grid grid-cols-2 gap-3 md:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] lg:gap-4">
        <Stat order={0} label="Submissions" value={t.total} hint="vs the period before" delta={change(t.total, p.total, null)} spark={each((q) => q.received + q.filtered + q.honeypot)} color="var(--foreground)" />
        <Stat order={1} label="Accepted" value={accepted} format={pct1} hint={`${t.received.toLocaleString()} stored`} delta={acceptedBefore === null || !t.total ? null : change(accepted, acceptedBefore, "up", true)} spark={each((q) => { const all = q.received + q.filtered + q.honeypot; return all ? (q.received / all) * 100 : 0; })} color="var(--chart-1)" />
        <Stat order={2} label="Blocked as spam" value={blocked} hint={`${t.honeypot.toLocaleString()} trap · ${t.filtered.toLocaleString()} filtered`} delta={change(blocked, p.blocked, "down")} spark={each((q) => q.filtered + q.honeypot)} color="var(--chart-2)" />
        <Stat order={3} label="Unique visitors" value={a.visitors.unique} hint={a.visitors.unique ? `${perVisitor.toFixed(1)} messages each` : `none in the last ${days}`} delta={change(a.visitors.unique, p.visitors, null)} color="var(--foreground)" />
        <Stat order={4} label="Relays sent" value={sentRate} format={(n) => (sends ? pct1(n) : "—")} hint={sends ? `${sends.toLocaleString()} sends · ${a.relays.failed.toLocaleString()} failed` : "no relays in use"} delta={sentBefore === null || !sends ? null : change(sentRate, sentBefore, "up", true)} color="var(--chart-3)" />
        <Stat order={5} label="Response time (p95)" value={a.latency.p95_ms ?? 0} format={(n) => (a.latency.p95_ms === null ? "—" : ms(n))} hint={a.latency.p50_ms === null ? "no data yet" : `median ${ms(a.latency.p50_ms)}`} delta={a.latency.p95_ms === null || p.p95_ms === null ? null : change(a.latency.p95_ms, p.p95_ms, "down")} color="var(--foreground)" />
      </section>

      <OverTime a={a} />

      <div className="grid gap-4 lg:grid-cols-[repeat(auto-fit,minmax(340px,1fr))]">
        <BusiestTimes a={a} />
        <RelayHealth a={a} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[repeat(auto-fit,minmax(300px,1fr))]">
        <Formats a={a} />
        <RankCard title="How they were sent" hint="Who vouched for each message" rows={authRows(a)} delay={400} />
        <RankCard title="Browsers and clients" hint="From the request's user agent" rows={a.agents} delay={440} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[repeat(auto-fit,minmax(300px,1fr))]">
        <RankCard title="Websites" hint="Where forms were submitted" rows={a.top_origins.map((o) => ({ name: o.origin.replace(/^https?:\/\//, ""), count: o.count }))} mono delay={440} />
        <RankCard title="Countries" hint="From the visitor's connection" rows={a.top_countries.map((o) => ({ name: o.country, count: o.count }))} delay={480} />
        <RankCard title="Why messages were blocked" hint="Block reasons and errors, each message once" rows={blockRows(a)} delay={520} />
      </div>

      {!inboxId && <ByInbox rows={a.by_inbox} />}
    </div>
  );
}
