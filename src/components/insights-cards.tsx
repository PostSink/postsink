import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FORMAT_LABEL } from "@/lib/message";
import { SPAM_LABELS } from "@/lib/hints";
import { cn } from "@/lib/utils";
import type { Analytics } from "@shared/types";

const n = (v: number) => v.toLocaleString("en-US");
const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : "—");
const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const KIND: Record<string, string> = { email: "Email", webhook: "Webhook", slack: "Slack", discord: "Discord", telegram: "Telegram", ntfy: "ntfy" };
const AUTH: Record<string, string> = { origin: "Website form", signature: "Signed webhook", api_key: "API key", url_key: "Key in the URL", dashboard: "Dashboard test" };
const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`);

function Heading({ title, hint }: { title: string; hint?: string }) {
  return (
    <CardHeader>
      <CardTitle className="font-semibold">{title}</CardTitle>
      {hint && <CardDescription className="mt-0.5 text-xs">{hint}</CardDescription>}
    </CardHeader>
  );
}

/** A relay as the person named it: what it is, then where it goes. */
const relayText = (r: { type: string; name: string }) => ({ kind: KIND[r.type] ?? r.type, to: r.name && r.name !== KIND[r.type] ? r.name : "" });

/** Messages by weekday and hour, darker where more arrived. Each row is read as a whole to a screen reader. */
export function BusiestTimes({ a }: { a: Analytics }) {
  const [at, setAt] = useState<{ d: number; h: number } | null>(null);
  const grid = a.heatmap;
  const top = Math.max(0, ...grid.flat());
  const level = (v: number) => (v === 0 || top === 0 ? 0 : Math.min(5, 1 + Math.floor((v / (top + 0.001)) * 5)));
  const shade = (l: number) => (l === 0 ? "var(--muted)" : `color-mix(in srgb, var(--chart-1) ${[0, 14, 32, 52, 76, 100][l]}%, var(--card))`);

  let peak = { v: 0, d: 0, h: 0 };
  grid.forEach((row, d) => row.forEach((v, h) => { if (v > peak.v) peak = { v, d, h }; }));
  const hours = Array.from({ length: 24 }, (_, h) => grid.reduce((sum, row) => sum + row[h], 0));
  const quiet = hours.indexOf(Math.min(...hours));
  const busy = hours.indexOf(Math.max(...hours));
  // Per-day averages need the number of weekdays and weekend days the period covers.
  const dayBuckets = a.granularity === "day" ? a.series.map((p) => new Date(p.bucket + "T00:00:00Z").getUTCDay()) : [];
  const weekend = dayBuckets.filter((d) => d === 0 || d === 6).length;
  const weekday = dayBuckets.length - weekend;
  const sum = (rows: number[][]) => rows.reduce((t, row) => t + row.reduce((x, y) => x + y, 0), 0);
  const facts: [string, string, string][] = a.granularity === "day" && weekday > 0 && weekend > 0
    ? [["Weekdays", n(Math.round(sum(grid.slice(0, 5)) / weekday)), "posts a day"], ["Weekends", n(Math.round(sum(grid.slice(5)) / weekend)), "posts a day"], ["Quietest hour", hour(quiet), "UTC"]]
    : [["Busiest hour", hour(busy), "UTC"], ["Quietest hour", hour(quiet), "UTC"]];

  return (
    <Card className="rise [--card-spacing:--spacing(5)]" style={{ animationDelay: "280ms" }}>
      <Heading title="Busiest times" hint="When posts arrive, by weekday and hour (UTC)" />
      <CardContent>
        {top === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No posts in this period.</p> : (
          <>
            <p className="text-sm">Most active: {DAYS[peak.d]}, {hour(peak.h)}–{hour((peak.h + 1) % 24)} UTC, with {n(peak.v)} {peak.v === 1 ? "post" : "posts"} in that hour{a.granularity === "day" ? " of the week" : ""}.</p>
            <div className="mt-4 grid grid-cols-[1.8rem_1fr] items-center gap-x-1.5 gap-y-[3px]">
              {grid.map((row, d) => (
                <div key={d} className="contents">
                  <span className="text-xs text-muted-foreground">{DAYS[d]}</span>
                  <div role="img" aria-label={`${DAYS[d]}: ${n(row.reduce((x, y) => x + y, 0))} posts, busiest at ${hour(row.indexOf(Math.max(...row)))}`} className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-[3px]">
                    {row.map((v, h) => <div key={h} className="aspect-square rounded-[3px]" style={{ background: shade(level(v)) }} onMouseEnter={() => setAt({ d, h })} onMouseLeave={() => setAt(null)} />)}
                  </div>
                </div>
              ))}
              <span />
              <div aria-hidden className="relative h-4 text-[11px] text-muted-foreground">{[0, 6, 12, 18].map((h) => <span key={h} className="absolute" style={{ left: `${(h / 24) * 100}%` }}>{String(h).padStart(2, "0")}</span>)}</div>
            </div>
            <div className="mt-2 flex min-h-5.5 items-center justify-between gap-3 text-xs text-muted-foreground">
              <span className="tabular-nums">{at ? `${DAYS[at.d]} ${hour(at.h)} UTC · ${n(grid[at.d][at.h])} ${grid[at.d][at.h] === 1 ? "post" : "posts"}` : "Point at a cell to read it"}</span>
              <span aria-hidden className="flex items-center gap-1 text-[11px]">Fewer {[1, 2, 3, 4, 5].map((l) => <span key={l} className="h-2.5 w-3.5 rounded-[3px]" style={{ background: shade(l) }} />)} More</span>
            </div>
            <dl className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-3 border-t pt-4">
              {facts.map(([k, v, s]) => (
                <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd><dd className="text-xs text-muted-foreground">{s}</dd></div>
              ))}
            </dl>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Each relay's sends in the period, split into sent, waiting and failed, and what failed most. */
export function RelayHealth({ a }: { a: Analytics }) {
  const rows = a.relay_health;
  return (
    <Card className="rise [--card-spacing:--spacing(5)]" style={{ animationDelay: "320ms" }}>
      <Heading title="Relay health" hint="Every send to a destination in this period" />
      <CardContent>
        {rows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">Nothing was relayed in this period.</p> : (
          <>
            <ul className="space-y-4">
              {rows.map((r) => {
                const total = r.sent + r.failed + r.waiting;
                const { kind, to } = relayText(r);
                return (
                  <li key={r.relay_id}>
                    <div className="mb-1.5 flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate"><strong className="font-semibold">{kind}</strong> {to && <span className="text-muted-foreground">{to}</span>}</span>
                      <span className="shrink-0 tabular-nums"><strong className="font-semibold">{pct(r.sent, total)}</strong> <span className="text-xs text-muted-foreground">{n(total)} {total === 1 ? "send" : "sends"}</span></span>
                    </div>
                    <div role="img" aria-label={`${kind} ${to}: ${r.sent} sent, ${r.failed} failed, ${r.waiting} waiting`} className="flex h-2 gap-0.5">
                      {r.sent > 0 && <span className="rounded-[3px] bg-ok" style={{ width: `${(r.sent / total) * 100}%` }} />}
                      {r.waiting > 0 && <span className="rounded-[3px] bg-muted-foreground/50" style={{ width: `${(r.waiting / total) * 100}%` }} />}
                      {r.failed > 0 && <span className="rounded-[3px] bg-destructive" style={{ width: `${(r.failed / total) * 100}%` }} />}
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="mt-3 flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-ok" />Sent</span>
              <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-muted-foreground/50" />Waiting or paused</span>
              <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-destructive" />Failed</span>
            </div>
            {a.relay_failures.length > 0 && (
              <div className="mt-4 border-t pt-3.5">
                <h3 className="mb-1 text-xs font-semibold text-muted-foreground">Most common failures</h3>
                <ul>
                  {a.relay_failures.map((f) => {
                    const { kind, to } = relayText(f);
                    return (
                      <li key={`${f.code}${f.relay_id}`} className="flex items-baseline gap-2.5 py-1.5 text-xs">
                        <code className="shrink-0 font-mono text-destructive">{f.code}</code>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground">{kind}{to && ` · ${to}`}</span>
                        <strong className="shrink-0 font-semibold tabular-nums">{n(f.count)}</strong>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

const FORMAT_COLOR = { json: "var(--chart-1)", form: "var(--chart-2)", text: "var(--chart-3)" } as const;

/** How messages were posted, from the content type alone, with the average body size. */
export function Formats({ a }: { a: Analytics }) {
  const total = a.formats.reduce((sum, f) => sum + f.count, 0);
  const rows = (["json", "form", "text"] as const).map((k) => a.formats.find((f) => f.format === k)).filter((f): f is Analytics["formats"][number] => !!f && f.count > 0);
  return (
    <Card className="rise [--card-spacing:--spacing(5)]" style={{ animationDelay: "360ms" }}>
      <Heading title="Formats" hint="By content type, with the average size" />
      <CardContent>
        {total === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">Nothing was stored in this period.</p> : (
          <>
            <div role="img" aria-label={rows.map((f) => `${FORMAT_LABEL[f.format]} ${pct(f.count, total)}`).join(", ")} className="flex h-3 gap-0.5">
              {rows.map((f) => <span key={f.format} className="rounded-[3px]" style={{ width: `${(f.count / total) * 100}%`, background: FORMAT_COLOR[f.format] }} />)}
            </div>
            <ul className="mt-3.5 space-y-2.5">
              {rows.map((f) => (
                <li key={f.format} className="flex items-center gap-2 text-xs">
                  <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: FORMAT_COLOR[f.format] }} />
                  <span className="flex-1">{FORMAT_LABEL[f.format]}</span>
                  {f.avg_size !== null && <span className="text-xs text-muted-foreground tabular-nums">avg {size(f.avg_size)}</span>}
                  <strong className="w-13 text-right font-semibold tabular-nums">{pct(f.count, total)}</strong>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** One list of names and counts as bars, longest first. */
export function RankCard({ title, hint, rows, mono, delay }: { title: string; hint: string; rows: { name: string; label?: string; count: number }[]; mono?: boolean; delay: number }) {
  const most = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Card className="rise [--card-spacing:--spacing(5)]" style={{ animationDelay: `${delay}ms` }}>
      <Heading title={title} hint={hint} />
      <CardContent className="space-y-3.5">
        {rows.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Nothing yet.</p> : rows.map((r) => (
          <div key={r.name}>
            <div className="mb-1.5 flex justify-between gap-3 text-xs">
              <span className={cn("min-w-0 truncate", mono && "font-mono text-xs")} title={r.name}>{r.label ?? r.name}{r.label && r.label !== r.name && <code className="ml-1.5 font-mono text-[11.5px] text-muted-foreground">{r.name}</code>}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{n(r.count)}</span>
            </div>
            <div className="h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-foreground/70 transition-[width] duration-600 ease-fluid" style={{ width: `${(r.count / most) * 100}%` }} /></div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export const authRows = (a: Analytics) => a.auth.map((r) => ({ name: AUTH[r.via] ?? r.via, count: r.count }));
/** Block reasons by name, with the code beside it. */
export const blockRows = (a: Analytics) => a.errors.map((r) => ({ name: r.code, label: SPAM_LABELS[r.code], count: r.count }));
