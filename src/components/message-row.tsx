import { useState } from "react";
import { Star, TriangleAlert } from "lucide-react";
import { CategoryChip } from "@/components/category";
import { SourceIcon } from "@/components/source-icon";
import { Checkbox } from "@/components/ui/checkbox";
import { SPAM_LABELS } from "@/lib/hints";
import { listTime, previewOf, titleOf } from "@/lib/message";
import { cn } from "@/lib/utils";
import type { Category } from "@shared/sources";
import type { MessageRecord } from "@shared/types";

/** Whether a copy of this post is failing to get somewhere. */
export const relayFailed = (m: MessageRecord) => m.status === "received" && (m.forward_status === "failed" || m.deliveries.some((d) => d.status === "failed"));

/** Chips a row has room for. The rest are counted. */
const CHIPS = 2;

/** One post in the list, on two lines: its title and time, then what it says and the categories it is in. */
export function MessageRow({ m, index, grows, leaving, active, checked, selecting, categories, onCheck, onOpen, onStar }: {
  m: MessageRecord; index: number; grows: boolean; leaving: boolean; active: boolean; checked: boolean; selecting: boolean; categories: Category[];
  onCheck: () => void; onOpen: () => void; onStar: () => void;
}) {
  const unread = m.status === "received" && !m.read;
  const spam = m.status !== "received";
  const title = titleOf(m) || "(empty)";
  const chips = categories.filter((c) => m.categories.includes(c.id));
  const [popped, setPopped] = useState(false);
  // How a row arrives is settled when it does: opening room for itself in a list already there, or rising with the first one.
  const [arrival] = useState(() => (grows ? { grows } : { grows, delay: `${Math.min(index, 10) * 25}ms` }));

  return (
    <div role="listitem" className={cn("grid transition-[grid-template-rows,opacity,translate,visibility] duration-400 ease-fluid", leaving ? "pointer-events-none invisible -translate-x-6 grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]", arrival.grows && "starting:-translate-x-6 starting:grid-rows-[0fr] starting:opacity-0")}>
      <div className="min-h-0 overflow-hidden">
        <div
          tabIndex={0} aria-current={active} data-unread={unread || undefined}
          onClick={onOpen} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(); } }}
          className={cn(!arrival.grows && "rise", "group/row flex cursor-pointer items-start gap-2.5 border-b py-[9px] pr-3 pl-3.5 outline-none transition-colors hover:bg-muted/70 focus-visible:bg-muted max-md:py-3", active ? "bg-tint hover:bg-tint" : checked && "bg-muted")}
          style={{ animationDelay: arrival.delay }}
        >
          {/* What it came from, which turns into its checkbox when pointed at, or while picking. */}
          <span className="relative mt-0.5 grid size-4 shrink-0 place-items-center" onClick={(e) => e.stopPropagation()}>
            <SourceIcon type={m.source_type} className={cn("size-[15px] text-muted-foreground transition-opacity", selecting ? "opacity-0" : "group-hover/row:opacity-0")} />
            <Checkbox checked={checked} onCheckedChange={onCheck} aria-label={`Select ${title}`} className={cn("absolute inset-0 size-4 after:absolute after:-inset-3", !selecting && "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100")} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex h-5 items-center gap-1.5">
              <span className={cn("min-w-0 truncate", unread && "font-semibold")}>{title}</span>
              {unread && <span role="img" aria-label="Unread" className="size-1.5 shrink-0 rounded-full bg-primary" />}
              <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
                {relayFailed(m) && <span role="img" aria-label="Relay failed" title="Relay failed" className="text-destructive"><TriangleAlert className="size-[13px]" /></span>}
                {!spam && !m.trashed && (
                  <button type="button" aria-label={m.starred ? "Remove star" : "Star"} title={m.starred ? "Remove star" : "Star"} onClick={(e) => { e.stopPropagation(); setPopped(!m.starred); onStar(); }}
                    className={cn("relative cursor-pointer rounded outline-none after:absolute after:-inset-2 focus-visible:ring-2 focus-visible:ring-ring max-md:after:-inset-3.5", m.starred ? "text-star" : "text-muted-foreground opacity-0 group-hover/row:opacity-100 hover:text-foreground focus-visible:opacity-100 max-md:opacity-60")}>
                    <Star className={cn("size-[13px] max-md:size-4", m.starred && "fill-current", m.starred && popped && "pop")} />
                  </button>
                )}
                <time className="text-xs text-muted-foreground tabular-nums" dateTime={new Date(m.created_at).toISOString()}>{listTime(m.created_at)}</time>
              </span>
            </div>
            <div className="flex h-5 items-center gap-1">
              <span className="mr-1 min-w-0 flex-1 truncate text-xs text-muted-foreground">{previewOf(m) || "—"}</span>
              {m.is_test && <span className="shrink-0 rounded-md bg-muted px-1.5 text-[11.5px] leading-5 font-medium text-muted-foreground">Test</span>}
              {spam && <span className="shrink-0 rounded-md bg-destructive/10 px-1.5 text-[11.5px] leading-5 font-medium text-destructive">{SPAM_LABELS[m.error_code ?? ""] ?? "Blocked"}</span>}
              {chips.slice(0, CHIPS).map((c) => <CategoryChip key={c.id} category={c} className="max-w-24" />)}
              {chips.length > CHIPS && <span className="shrink-0 text-xs text-muted-foreground" title={chips.slice(CHIPS).map((c) => c.name).join(", ")}>+{chips.length - CHIPS}</span>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Rows still to come. */
export function MessageSkeletons() {
  return (
    <div aria-label="Loading posts">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex gap-2.5 border-b px-3.5 py-3">
          <span className="size-4 shrink-0 rounded bg-muted" />
          <span className="flex flex-1 flex-col gap-2.5"><span className="sheen h-2.5 w-[46%] rounded" /><span className="sheen h-2.5 w-[82%] rounded" /></span>
        </div>
      ))}
    </div>
  );
}
