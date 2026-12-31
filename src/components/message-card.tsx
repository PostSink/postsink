import { Fragment, useMemo, useState } from "react";
import { Maximize2, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { Find, Leaf, TreeBody, plural, size } from "@/components/data-tree";
import { formatOf, jsonEntries, type Format } from "@/lib/message";
import { cn } from "@/lib/utils";
import { payloadStats } from "@shared/message-view";
import type { MessageRecord } from "@shared/types";

type Tab = "body" | "raw" | "headers";

/** The body again as it was sent, rebuilt from the stored fields: JSON, URL-encoded form fields, or the text. */
function rawOf(m: MessageRecord, format: Format): string {
  if (format === "json") return JSON.stringify(Object.fromEntries(jsonEntries(m)), null, 2);
  if (format === "form") return new URLSearchParams(m.payload).toString().replace(/&/g, "&\n");
  return m.payload.map(([, v]) => v).join("\n");
}

function Fields({ fields, links }: { fields: [string, string][]; links: boolean }) {
  return (
    <dl className="divide-y text-sm">
      {fields.map(([k, v], i) => (
        <div key={i} className="grid gap-x-4 gap-y-0.5 px-4 py-2 sm:grid-cols-[minmax(120px,26%)_1fr]">
          <dt className="font-mono text-xs break-all text-muted-foreground">{k}</dt>
          <dd className="min-w-0"><Leaf value={v} links={links} /></dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The message, in one box of one size whatever it holds: a JSON tree, form fields or plain text under Body, the same
 * again as it was sent under Raw, and the request's headers. Long ones scroll inside the box.
 */
export function MessageCard({ m }: { m: MessageRecord }) {
  const format = formatOf(m);
  const [tab, setTab] = useState<Tab>("body");
  const [query, setQuery] = useState("");
  const [full, setFull] = useState(false);
  // Anything that came in as Spam is shown, never linked to.
  const links = m.status === "received";
  const entries = useMemo(() => (format === "json" ? jsonEntries(m) : []), [m, format]);
  const data = useMemo(() => Object.fromEntries(entries), [entries]);
  const raw = useMemo(() => rawOf(m, format), [m, format]);
  const headers = Object.entries(m.headers ?? {});
  const stats = useMemo(() => (format === "json" ? payloadStats(data) : null), [data, format]);
  const lines = m.payload.map(([, v]) => v).join("\n").split(/\r?\n/).length;
  const about = [
    m.headers?.["content-type"],
    format === "json" && stats ? `${size(stats.bytes)} · ${plural(stats.keys, "top-level key")} · ${plural(stats.values, "value")}` : format === "form" ? plural(m.payload.length, "field") : plural(lines, "line"),
  ].filter(Boolean).join(" · ");

  const tabs: [Tab, string][] = [["body", "Body"], ["raw", "Raw"], ["headers", `Headers (${headers.length})`]];
  const move = (e: React.KeyboardEvent, at: number, pre: string) => {
    const next = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    const to = tabs[(next + tabs.length) % tabs.length][0];
    setTab(to);
    document.getElementById(`${pre}tab-${to}`)?.focus();
  };

  const panel = (inFull: boolean) => (
    <div role="tabpanel" id={`${inFull ? "full-" : ""}message-panel`} aria-labelledby={`${inFull ? "full-" : ""}tab-${tab}`} tabIndex={0} className={cn("min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset", inFull && "mx-auto w-full max-w-[1100px]")}>
      {tab === "body" && format === "json" && <div className="p-2"><TreeBody entries={entries} data={data} query={query} links={links} /></div>}
      {tab === "body" && format === "form" && <Fields fields={m.payload} links={links} />}
      {tab === "body" && format === "text" && <p className="p-4 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{raw}</p>}
      {tab === "raw" && <pre className="p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"><code>{raw}</code></pre>}
      {tab === "headers" && (headers.length
        ? <dl className="grid gap-x-4 gap-y-1.5 p-4 font-mono text-xs sm:grid-cols-[minmax(120px,26%)_1fr]">{headers.map(([k, v]) => <Fragment key={k}><dt className="break-all text-muted-foreground">{k}</dt><dd className="min-w-0 break-all">{v}</dd></Fragment>)}</dl>
        : <p className="p-4 text-sm text-muted-foreground">No request headers were kept for this post.</p>)}
    </div>
  );

  const bar = (inFull: boolean) => (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5">
        <div role="tablist" aria-label="Post view" className="flex gap-0.5 rounded-lg bg-muted p-0.5">
          {tabs.map(([id, label], at) => (
            <button key={id} type="button" role="tab" id={`${inFull ? "full-" : ""}tab-${id}`} aria-selected={tab === id} aria-controls={`${inFull ? "full-" : ""}message-panel`} tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)} onKeyDown={(e) => move(e, at, inFull ? "full-" : "")}
              className={cn("h-6 cursor-pointer rounded-md px-2.5 text-xs max-md:h-9 font-medium text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50", tab === id && "bg-card text-foreground shadow-sm")}>{label}</button>
          ))}
        </div>
        <p className="mr-auto min-w-0 flex-1 basis-40 truncate text-xs text-muted-foreground">{about}</p>
        <CopyButton value={tab === "headers" ? headers.map(([k, v]) => `${k}: ${v}`).join("\n") : raw} label={tab === "headers" ? "headers" : "message"} size="sm" />
        {!inFull && <Button type="button" variant="ghost" size="icon" aria-label="Open the post full screen" title="Open full screen" onClick={() => setFull(true)}><Maximize2 /></Button>}
      </div>
      {tab === "body" && format === "json" && <div className="border-b px-3 py-2"><Find value={query} onChange={setQuery} /></div>}
    </>
  );

  return (
    <section className="flex h-[clamp(380px,58vh,640px)] flex-col overflow-hidden rounded-[10px] border bg-card" aria-label="What it says">
      {bar(false)}
      {panel(false)}
      <Dialog.Root open={full} onOpenChange={setFull}>
        <Dialog.Portal>
          <Dialog.Content className="fixed inset-0 z-50 flex flex-col bg-background text-sm text-foreground outline-none" aria-describedby={undefined}>
            <div className="flex shrink-0 items-center gap-2 border-b bg-card px-2 py-2 sm:px-4">
              <Dialog.Close asChild><Button variant="ghost" size="icon" aria-label="Close the full screen view"><X /></Button></Dialog.Close>
              <Dialog.Title className="truncate font-semibold">Post</Dialog.Title>
            </div>
            {bar(true)}
            {panel(true)}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
