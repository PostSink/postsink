import { Link } from "react-router-dom";
import { RiStarFill, RiStarLine } from "@remixicon/react";
import { CategoryChip } from "@/components/category";
import { SourceAvatar } from "@/components/source-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Item, ItemActions, ItemContent, ItemDescription, ItemHeader, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { SPAM_LABELS } from "@/lib/hints";
import { listTime, previewOf, titleOf } from "@/lib/message";
import { useAhead } from "@/lib/api";
import type { Category, Source } from "@shared/sources";
import type { MessageRecord } from "@shared/types";

/** Whether a copy of this post is failing to get somewhere. */
export const relayFailed = (m: MessageRecord) => m.status === "received" && (m.forward_status === "failed" || m.deliveries.some((d) => d.status === "failed"));

/** One post in the list, as shadcn's Item: who it is from, its title and time, what it says, its source and the categories it is in. The open one is outlined. */
export function MessageRow({ m, to, active, checked, selecting, categories, source, onCheck, onOpen, onStar }: {
  m: MessageRecord; to: string; active: boolean; checked: boolean; selecting: boolean; categories: Category[]; source?: Source; onCheck: () => void; onOpen: () => void; onStar: () => void;
}) {
  const unread = m.status === "received" && !m.read;
  const spam = m.status !== "received";
  const title = titleOf(m) || "(empty)";
  const chips = categories.filter((c) => m.categories.includes(c.id));
  const failed = relayFailed(m);
  const ahead = useAhead({ message: m.id });
  /** A press on a control in the row is for it, not for the row. */
  const own = (act?: () => void) => (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); act?.(); };
  return (
    <div role="listitem">
      <Item asChild size="sm" variant={active ? "outline" : checked ? "muted" : "default"}>
        <Link to={to} aria-current={active || undefined} data-unread={unread || undefined} {...ahead} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onOpen(); }}>
          <ItemMedia>{selecting ? <Checkbox checked={checked} onClick={own(onCheck)} aria-label={`Select ${title}`} /> : <SourceAvatar source={source} type={m.source_type} />}</ItemMedia>
          <ItemContent>
            <ItemHeader>
              <ItemTitle><span className="line-clamp-1 wrap-anywhere">{title}</span></ItemTitle>
              <ItemActions>
                <time className="text-xs whitespace-nowrap text-muted-foreground" dateTime={new Date(m.created_at).toISOString()}>{listTime(m.created_at)}</time>
                {!spam && !m.trashed && (
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={m.starred ? "Remove star" : "Star"} aria-pressed={m.starred} title={m.starred ? "Remove star" : "Star"} onClick={own(onStar)}>{m.starred ? <RiStarFill /> : <RiStarLine />}</Button>
                )}
              </ItemActions>
            </ItemHeader>
            <ItemDescription><span className="wrap-anywhere">{previewOf(m) || "—"}</span></ItemDescription>
            {(unread || failed || m.is_test || spam || source || chips.length > 0) && (
              <div className="flex flex-wrap gap-1">
                {unread && <Badge>Unread</Badge>}
                {failed && <Badge variant="destructive">Relay failed</Badge>}
                {spam && <Badge variant="destructive">{SPAM_LABELS[m.error_code ?? ""] ?? "Blocked"}</Badge>}
                {m.is_test && <Badge variant="secondary">Test</Badge>}
                {source && <Badge variant="secondary">{source.name}</Badge>}
                {chips.map((c) => <CategoryChip key={c.id} category={c} />)}
              </div>
            )}
          </ItemContent>
        </Link>
      </Item>
    </div>
  );
}

/** Rows still to come. */
export function MessageSkeletons() {
  return <div aria-label="Loading posts" className="grid gap-2.5">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-20" />)}</div>;
}
