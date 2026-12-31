import { Fragment, useMemo, useState } from "react";
import { RiCloseLine, RiFullscreenLine } from "@remixicon/react";
import { Dialog } from "radix-ui";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Find, Leaf, TreeBody, plural, size } from "@/components/data-tree";
import { formatOf, jsonEntries, type Format } from "@/lib/message";
import { payloadStats } from "@shared/message-view";
import type { MessageRecord } from "@shared/types";

type Tab = "body" | "raw" | "headers";

/** The body again as it was sent, rebuilt from the stored fields: JSON, URL-encoded form fields, or the text. */
function rawOf(m: MessageRecord, format: Format): string {
  if (format === "json") return JSON.stringify(Object.fromEntries(jsonEntries(m)), null, 2);
  if (format === "form") return new URLSearchParams(m.payload).toString().replace(/&/g, "&\n");
  return m.payload.map(([, v]) => v).join("\n");
}

function Pairs({ fields, render }: { fields: [string, string][]; render: (value: string) => React.ReactNode }) {
  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[minmax(8rem,25%)_1fr]">
      {fields.map(([k, v], i) => <Fragment key={i}><dt className="font-mono text-xs break-all text-muted-foreground">{k}</dt><dd className="min-w-0">{render(v)}</dd></Fragment>)}
    </dl>
  );
}

/**
 * The message: a JSON tree, form fields or plain text under Body, the same again as it was sent under Raw, and the
 * request's headers.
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
  const copy = <CopyButton value={tab === "headers" ? headers.map(([k, v]) => `${k}: ${v}`).join("\n") : raw} label={tab === "headers" ? "headers" : "message"} size="sm" />;

  const view = (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
      <TabsList aria-label="Post view">{tabs.map(([id, label]) => <TabsTrigger key={id} value={id}>{label}</TabsTrigger>)}</TabsList>
      <TabsContent value="body">
        {format === "json" && <div className="flex flex-col gap-2"><Find value={query} onChange={setQuery} /><TreeBody entries={entries} data={data} query={query} links={links} /></div>}
        {format === "form" && <Pairs fields={m.payload} render={(v) => <Leaf value={v} links={links} />} />}
        {format === "text" && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{raw}</p>}
      </TabsContent>
      <TabsContent value="raw"><pre className="font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"><code>{raw}</code></pre></TabsContent>
      <TabsContent value="headers">
        {headers.length ? <Pairs fields={headers} render={(v) => <span className="font-mono text-xs break-all">{v}</span>} /> : <p className="text-muted-foreground">No request headers were kept for this post.</p>}
      </TabsContent>
    </Tabs>
  );

  return (
    <Card aria-label="What it says">
      <CardHeader>
        <CardTitle>Post</CardTitle>
        <CardDescription>{about}</CardDescription>
        <CardAction>{copy}<Button type="button" variant="ghost" size="icon-sm" aria-label="Open the post full screen" title="Open full screen" onClick={() => setFull(true)}><RiFullscreenLine /></Button></CardAction>
      </CardHeader>
      <CardContent>{!full && view}</CardContent>
      <Dialog.Root open={full} onOpenChange={setFull}>
        <Dialog.Portal>
          <Dialog.Content className="fixed inset-0 z-50 flex flex-col gap-4 overflow-y-auto bg-background p-4 text-sm outline-none" aria-describedby={undefined}>
            <div className="flex items-center gap-2">
              <Dialog.Close asChild><Button variant="ghost" size="icon-sm" aria-label="Close the full screen view"><RiCloseLine /></Button></Dialog.Close>
              <Dialog.Title className="flex-1 font-heading text-base font-medium">Post</Dialog.Title>
              {copy}
            </div>
            {view}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </Card>
  );
}
