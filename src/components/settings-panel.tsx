// What Account settings is built from: cards ruled into rows, and the controls that sit in them.

import type { ComponentProps, ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** Settings controls are the stock size, and a finger taller on a phone. */
export const settingsButton = "px-3 max-md:h-10";
export const settingsField = "bg-card max-md:h-10 dark:bg-input/30";

export function Panel({ className, ...props }: ComponentProps<typeof Card>) {
  return <Card className={cn("rise gap-0 divide-y rounded-[10px] py-0 shadow-none", className)} {...props} />;
}

/** What a row is about on the left, what can be done about it on the right; one under the other when narrow. */
export function Row({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3", className)} {...props} />;
}

/** A switch drawn a size up where a finger works it. */
export const phoneSwitch = "max-sm:origin-right max-sm:scale-125";

/** A heading row whose one button stays beside the title on a phone, instead of dropping under the text. */
export const headRow = "max-sm:flex-nowrap max-sm:items-start max-sm:gap-x-3";

export function Title({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cn("text-sm font-semibold", className)}>{children}</h2>;
}

/** A name and one line about it. */
export function About({ title, heading, children, className }: { title: ReactNode; heading?: boolean; children?: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      {heading ? <Title>{title}</Title> : <div className="font-medium">{title}</div>}
      {children && <div className="text-xs text-muted-foreground">{children}</div>}
    </div>
  );
}

/** One choice of a few, as a tile. */
export function choiceTile(on: boolean) {
  return cn("cursor-pointer rounded-lg border text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50", on ? "border-primary bg-tint" : "border-border bg-card hover:bg-muted/50");
}

/** A mail relay's own panel head: its initials, whether it is connected, and what can be done. */
export function ConnectorHead({ mark, name, connected, status, children }: { mark: string; name: string; connected: boolean; status: ReactNode; children?: ReactNode }) {
  return (
    <Row>
      <div className="flex min-w-0 items-center gap-3.5">
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted font-semibold">{mark}</span>
        <div className="min-w-0">
          <Title>{name}</Title>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <span className={cn("size-2 shrink-0 rounded-full", connected ? "bg-ok" : "bg-muted-foreground")} />{status}
          </div>
        </div>
      </div>
      {children && <div className="flex flex-wrap gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:[&>:last-child:nth-child(odd)]:col-span-2">{children}</div>}
    </Row>
  );
}

/** On a phone each row stands by itself: its name, then its figures, each under the column name its `data-label` gives. */
const stacked = "max-sm:block max-sm:min-w-0 max-sm:[&_thead]:hidden max-sm:[&_tbody]:block max-sm:[&_tbody_tr]:grid max-sm:[&_tbody_tr]:grid-cols-2 max-sm:[&_tbody_tr]:gap-x-4 max-sm:[&_tbody_tr]:gap-y-2.5 max-sm:[&_tbody_tr]:px-4 max-sm:[&_tbody_tr]:py-3 max-sm:[&_td]:p-0 max-sm:[&_th]:p-0 max-sm:[&_tbody_th]:col-span-full max-sm:[&_tbody_th]:break-words max-sm:[&_td[colspan]]:col-span-full max-sm:[&_td[data-label]]:before:block max-sm:[&_td[data-label]]:before:text-xs max-sm:[&_td[data-label]]:before:font-normal max-sm:[&_td[data-label]]:before:text-muted-foreground max-sm:[&_td[data-label]]:before:content-[attr(data-label)]";

/** A table that runs to the edges of its panel. Fixed shares, so it doesn't shift as rows change. */
export function PanelTable({ head, children, className }: { head: [string, string][]; children: ReactNode; className?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className={cn("w-full min-w-[520px] border-collapse tabular-nums [&_td]:h-11 [&_td]:px-4 [&_td]:py-1.5 [&_td_[role=switch]]:align-middle [&_th]:px-4 [&_th]:py-1.5 [&_th]:text-left [&_tbody_tr]:border-t", stacked, className)}>
        <thead>
          <tr>{head.map(([name, width]) => <th key={name} scope="col" style={{ width }} className="h-8 bg-muted/60 text-xs font-medium text-muted-foreground">{name}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
