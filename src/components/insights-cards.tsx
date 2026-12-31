import { useId, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FORMAT_LABEL } from "@/lib/message";
import { SPAM_LABELS } from "@/lib/hints";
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
      <CardTitle>{title}</CardTitle>
      {hint && <CardDescription>{hint}</CardDescription>}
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
    <Card>
      <Heading title="Busiest times" hint="When posts arrive, by weekday and hour (UTC)" />
      <CardContent>
        {top === 0 ? <p className="text-muted-foreground">No posts in this period.</p> : (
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
              <div aria-hidden className="relative h-4 text-xs text-muted-foreground">{[0, 6, 12, 18].map((h) => <span key={h} className="absolute" style={{ left: `${(h / 24) * 100}%` }}>{String(h).padStart(2, "0")}</span>)}</div>
            </div>
            <div className="mt-2 flex min-h-5.5 items-center justify-between gap-3 text-xs text-muted-foreground">
              <span className="tabular-nums">{at ? `${DAYS[at.d]} ${hour(at.h)} UTC · ${n(grid[at.d][at.h])} ${grid[at.d][at.h] === 1 ? "post" : "posts"}` : "Point at a cell to read it"}</span>
              <span aria-hidden className="flex items-center gap-1 text-xs">Fewer {[1, 2, 3, 4, 5].map((l) => <span key={l} className="h-2.5 w-3.5 rounded-[3px]" style={{ background: shade(l) }} />)} More</span>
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

/** A name, its count, and a bar for its share: shadcn's Progress with a label. */
export function Bar({ name, value, share }: { name: ReactNode; value: ReactNode; share: number }) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}><span className="min-w-0 truncate">{name}</span><span className="ml-auto text-muted-foreground tabular-nums">{value}</span></FieldLabel>
      <Progress id={id} value={share} />
    </Field>
  );
}

/** Each relay's sends in the period, split into sent, waiting and failed, and what failed most. */
export function RelayHealth({ a }: { a: Analytics }) {
  const rows = a.relay_health;
  return (
    <Card>
      <Heading title="Relay health" hint="Every send to a destination in this period" />
      <CardContent>
        {rows.length === 0 ? <p className="text-muted-foreground">Nothing was relayed in this period.</p> : (
          <Table>
            <TableHeader><TableRow><TableHead>Relay</TableHead><TableHead>Sent</TableHead><TableHead>Waiting</TableHead><TableHead>Failed</TableHead><TableHead>Delivered</TableHead></TableRow></TableHeader>
            <TableBody>
              {rows.map((r) => {
                const { kind, to } = relayText(r);
                return <TableRow key={r.relay_id}><TableCell>{kind}{to && ` · ${to}`}</TableCell><TableCell>{n(r.sent)}</TableCell><TableCell>{n(r.waiting)}</TableCell><TableCell>{n(r.failed)}</TableCell><TableCell>{pct(r.sent, r.sent + r.failed + r.waiting)}</TableCell></TableRow>;
              })}
            </TableBody>
          </Table>
        )}
        {a.relay_failures.length > 0 && (
          <Table>
            <TableHeader><TableRow><TableHead>Most common failures</TableHead><TableHead>Relay</TableHead><TableHead>Times</TableHead></TableRow></TableHeader>
            <TableBody>
              {a.relay_failures.map((f) => {
                const { kind, to } = relayText(f);
                return <TableRow key={`${f.code}${f.relay_id}`}><TableCell><Badge variant="destructive">{f.code}</Badge></TableCell><TableCell>{kind}{to && ` · ${to}`}</TableCell><TableCell>{n(f.count)}</TableCell></TableRow>;
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** How messages were posted, from the content type alone, with the average body size. */
export function Formats({ a }: { a: Analytics }) {
  const total = a.formats.reduce((sum, f) => sum + f.count, 0);
  const rows = (["json", "form", "text"] as const).map((k) => a.formats.find((f) => f.format === k)).filter((f): f is Analytics["formats"][number] => !!f && f.count > 0);
  return (
    <Card>
      <Heading title="Formats" hint="By content type, with the average size" />
      <CardContent>
        {total === 0 ? <p className="text-muted-foreground">Nothing was stored in this period.</p>
          : <FieldGroup>{rows.map((f) => <Bar key={f.format} name={FORMAT_LABEL[f.format]} value={`${f.avg_size !== null ? `avg ${size(f.avg_size)} · ` : ""}${pct(f.count, total)}`} share={(f.count / total) * 100} />)}</FieldGroup>}
      </CardContent>
    </Card>
  );
}

/** One list of names and counts as bars, longest first. */
export function RankCard({ title, hint, rows }: { title: string; hint: string; rows: { name: string; label?: string; count: number }[] }) {
  const most = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Card>
      <Heading title={title} hint={hint} />
      <CardContent>
        {rows.length === 0 ? <p className="text-muted-foreground">Nothing yet.</p>
          : <FieldGroup>{rows.map((r) => <Bar key={r.name} name={<span title={r.name}>{r.label ?? r.name}</span>} value={n(r.count)} share={(r.count / most) * 100} />)}</FieldGroup>}
      </CardContent>
    </Card>
  );
}

export const authRows = (a: Analytics) => a.auth.map((r) => ({ name: AUTH[r.via] ?? r.via, count: r.count }));
/** Block reasons by name, with the code beside it. */
export const blockRows = (a: Analytics) => a.errors.map((r) => ({ name: r.code, label: SPAM_LABELS[r.code], count: r.count }));
