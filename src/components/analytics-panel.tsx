import { useState } from "react";
import { Link } from "react-router-dom";
import { RiArrowRightDownLine, RiArrowRightUpLine } from "@remixicon/react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BusiestTimes, Formats, RankCard, RelayHealth, authRows, blockRows } from "@/components/insights-cards";
import { countLabel, useAnalytics, useInboxes } from "@/lib/api";
import { CategoryDot } from "@/components/category";
import { SourceIcon } from "@/components/source-icon";
import { pathFor } from "@/lib/scope";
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

/** One figure, as a card of shadcn's section-cards block. */
function Stat({ label, value, hint, delta }: { label: string; value: string; hint: string; delta?: Change }) {
  return (
    <Card className="@container/card">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{value}</CardTitle>
        {delta && <CardAction><Badge variant={delta.tone === "bad" ? "destructive" : "outline"}>{delta.up ? <RiArrowRightUpLine /> : <RiArrowRightDownLine />}{delta.text}</Badge></CardAction>}
      </CardHeader>
      <CardFooter className="flex-col items-start gap-1.5 text-sm"><div className="text-muted-foreground">{hint}</div></CardFooter>
    </Card>
  );
}

function OverTime({ a }: { a: Analytics }) {
  const [table, setTable] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Submissions over time</CardTitle>
        <CardDescription>{KEYS.map((k) => `${a.totals[k].toLocaleString()} ${config[k].label.toLowerCase()}`).join(" · ")}. UTC, {a.granularity === "hour" ? "per hour" : "per day"}.</CardDescription>
        <CardAction><Button variant="outline" size="sm" onClick={() => setTable(!table)}>{table ? "Show chart" : "Show table"}</Button></CardAction>
      </CardHeader>
      <CardContent>
        {table ? (
          <Table>
            <TableHeader>
              <TableRow><TableHead>When</TableHead>{KEYS.map((k) => <TableHead key={k}>{config[k].label}</TableHead>)}</TableRow>
            </TableHeader>
            <TableBody>
              {a.series.map((p) => (
                <TableRow key={p.bucket}><TableCell>{tickLabel(p.bucket, a.granularity)}</TableCell>{KEYS.map((k) => <TableCell key={k}>{p[k]}</TableCell>)}</TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <ChartContainer config={config} className="aspect-auto h-[250px] w-full">
            <AreaChart data={a.series} margin={{ left: 0, right: 4, top: 8 }} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="bucket" tickLine={false} axisLine={false} tickMargin={8} minTickGap={32} tickFormatter={(b) => tickLabel(b, a.granularity)} />
              <YAxis allowDecimals={false} tickCount={3} tickLine={false} axisLine={false} width={32} />
              <ChartTooltip cursor={false} content={<ChartTooltipContent indicator="dot" labelFormatter={(_, items) => tickLabel(String(items[0]?.payload?.bucket ?? ""), a.granularity)} />} />
              {KEYS.map((k) => (
                <Area key={k} dataKey={k} type="linear" stackId="1" stroke={`var(--color-${k})`} strokeWidth={2} fill={`var(--color-${k})`} fillOpacity={FILL[k]} />
              ))}
              <ChartLegend content={<ChartLegendContent />} />
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}

/** Where posts were filed and what let them in, side by side. A category opens its own Insights. */
function ByCategory({ rows }: { rows: Analytics["by_category"] }) {
  return (
    <Card>
      <CardHeader><CardTitle>By category</CardTitle><CardDescription>A post can be in several. Pick one to see only its numbers.</CardDescription></CardHeader>
      <CardContent>
        {!rows.length ? <p className="text-muted-foreground">No posts in a category in this period.</p> : (
          <ItemGroup>{rows.map((r) => (
            <Item key={r.id} asChild size="xs"><Link to={pathFor("insights", r.id)}>
              <ItemMedia variant="icon"><CategoryDot color={r.color} /></ItemMedia>
              <ItemContent><ItemTitle>{r.name}</ItemTitle></ItemContent>
              <ItemActions><Badge variant="secondary">{r.count.toLocaleString()}</Badge></ItemActions>
            </Link></Item>
          ))}</ItemGroup>
        )}
      </CardContent>
    </Card>
  );
}

function BySource({ rows }: { rows: Analytics["by_source"] }) {
  return (
    <Card>
      <CardHeader><CardTitle>By source</CardTitle><CardDescription>What each one sent, and how much of it was blocked.</CardDescription></CardHeader>
      <CardContent>
        {!rows.length ? <p className="text-muted-foreground">No posts from a source in this period.</p> : (
          <Table>
            <TableHeader><TableRow><TableHead>Source</TableHead><TableHead>Accepted</TableHead><TableHead>Blocked</TableHead></TableRow></TableHeader>
            <TableBody>{rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell><Button asChild variant="link" size="sm"><Link to={`/mail?source=${r.id}`}><SourceIcon type={r.type} />{r.name}</Link></Button></TableCell>
                <TableCell>{r.received.toLocaleString()}</TableCell><TableCell>{r.blocked.toLocaleString()}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** What needs a look right now, whatever the period: the same counts as the sidebar, one tap from the list. */
function RightNow({ trash }: { trash: number }) {
  const { data } = useInboxes();
  const mine = data?.inboxes ?? [];
  if (!data) return null;
  const sum = (pick: (s: (typeof mine)[number]["stats"]) => number) => mine.reduce((total, i) => total + pick(i.stats), 0);
  const items = [
    { n: sum((s) => s.unread), label: "unread", to: pathFor("messages"), bad: false },
    { n: sum((s) => s.relay_failed), label: "relay failed", to: pathFor("failed"), bad: true },
    { n: sum((s) => s.spam), label: "in Spam", to: pathFor("spam"), bad: false },
    { n: trash, label: "in Trash", to: pathFor("trash"), bad: false },
  ];
  return (
    <section aria-label="Needs attention now" className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground">Right now</span>
      {items.map((i) => <Button key={i.label} asChild variant="outline" size="sm"><Link to={i.to}>{i.label}<Badge variant={i.bad && i.n > 0 ? "destructive" : "secondary"}>{countLabel(i.n)}</Badge></Link></Button>)}
    </section>
  );
}

export function AnalyticsPanel({ range, categoryId }: { range: Range; categoryId?: string }) {
  const { data } = useAnalytics(range, categoryId);
  const a = data?.analytics;

  if (!a) {
    return <div className="flex flex-col gap-4"><Skeleton className="h-32 w-full" /><Skeleton className="h-80 w-full" /></div>;
  }

  const t = a.totals;
  const p = a.previous;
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
    <div className="@container/main flex flex-col gap-4">
      {!categoryId && <RightNow trash={a.trash} />}

      <section aria-label="Totals" className="grid grid-cols-1 gap-4 @xl/main:grid-cols-2 @5xl/main:grid-cols-3">
        <Stat label="Submissions" value={t.total.toLocaleString()} hint="vs the period before" delta={change(t.total, p.total, null)} />
        <Stat label="Accepted" value={pct1(accepted)} hint={`${t.received.toLocaleString()} stored`} delta={acceptedBefore === null || !t.total ? null : change(accepted, acceptedBefore, "up", true)} />
        <Stat label="Blocked as spam" value={blocked.toLocaleString()} hint={`${t.honeypot.toLocaleString()} trap · ${t.filtered.toLocaleString()} filtered`} delta={change(blocked, p.blocked, "down")} />
        <Stat label="Unique visitors" value={a.visitors.unique.toLocaleString()} hint={a.visitors.unique ? `${perVisitor.toFixed(1)} posts each` : `none in the last ${days}`} delta={change(a.visitors.unique, p.visitors, null)} />
        <Stat label="Relays sent" value={sends ? pct1(sentRate) : "—"} hint={sends ? `${sends.toLocaleString()} sends · ${a.relays.failed.toLocaleString()} failed` : "no relays in use"} delta={sentBefore === null || !sends ? null : change(sentRate, sentBefore, "up", true)} />
        <Stat label="Response time (p95)" value={a.latency.p95_ms === null ? "—" : ms(a.latency.p95_ms)} hint={a.latency.p50_ms === null ? "no data yet" : `median ${ms(a.latency.p50_ms)}`} delta={a.latency.p95_ms === null || p.p95_ms === null ? null : change(a.latency.p95_ms, p.p95_ms, "down")} />
      </section>

      <OverTime a={a} />

      <div className="grid gap-4 @3xl/main:grid-cols-2">
        {!categoryId && <ByCategory rows={a.by_category} />}
        <BySource rows={a.by_source} />
        <BusiestTimes a={a} />
        <RelayHealth a={a} />
        <Formats a={a} />
        <RankCard title="How they were sent" hint="Who vouched for each post" rows={authRows(a)} />
        <RankCard title="Browsers and clients" hint="From the request's user agent" rows={a.agents} />
        <RankCard title="Websites" hint="Where forms were submitted" rows={a.top_origins.map((o) => ({ name: o.origin.replace(/^https?:\/\//, ""), count: o.count }))} />
        <RankCard title="Countries" hint="From the visitor's connection" rows={a.top_countries.map((o) => ({ name: o.country, count: o.count }))} />
        <RankCard title="Why posts were blocked" hint="Block reasons and errors, each post once" rows={blockRows(a)} />
      </div>
    </div>
  );
}
