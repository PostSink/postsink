import { useState } from "react";
import { RiAddLine, RiDeleteBinLine, RiMoreLine } from "@remixicon/react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { TableCell, TableRow } from "@/components/ui/table";
import { FieldDescription } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { CategoryChip } from "@/components/category";
import { AddSource, EditSource, Once } from "@/components/inbox/source-drawer";
import { About, Panel, PanelTable, Row } from "@/components/settings-panel";
import { Endpoint, useAddress } from "@/components/source-guide";
import { SourceIcon } from "@/components/source-icon";
import { CodeBlock } from "@/components/copy-button";
import { api, MAIL_KEYS, timeAgo, useApiMutation, useInstance } from "@/lib/api";
import { categoriesOfSource } from "@/lib/categories";
import type { Rule } from "@shared/rules";
import type { Category, Source } from "@shared/sources";
import { fullInboxUrl, inboxAddress, type ApiKey, type Inbox } from "@shared/types";

/** A section's heading on the page itself, with its one button. */
export function Section({ title, children, action, ...rest }: { title: string; children?: React.ReactNode; action?: React.ReactNode } & { "data-tour"?: string }) {
  return (
    <div className="flex items-center justify-between gap-4" {...rest}>
      <div className="min-w-0"><h2 className="font-heading text-base font-medium">{title}</h2>{children && <p className="text-sm text-muted-foreground">{children}</p>}</div>
      {action}
    </div>
  );
}

const proof = (s: Source) => s.type === "website" ? `${s.allowed_origins.map((o) => o.replace(/^https?:\/\//, "")).join(", ")}${s.turnstile_enabled ? ", Turnstile" : ""}` : s.type === "key" ? "API key" : s.type === "url" ? "Key in the URL" : "Signing secret";

export function ConnectTab({ inbox, sources, categories, rules, keys }: { inbox: Inbox; sources: Source[]; categories: Category[]; rules: Rule[]; keys: ApiKey[] }) {
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const url = useAddress();
  const instance = useInstance().data?.instance;
  const editing = sources.find((s) => s.id === open);
  const toggle = useApiMutation((v: { id: string; enabled: boolean }) => api(`/inboxes/${inbox.id}/sources/${v.id}`, { method: "PATCH", body: { enabled: v.enabled } }), MAIL_KEYS);
  return (
    <>
      <div className="flex flex-col gap-4">
        <Section title="Your address">Send everything here: forms, webhooks and scripts.</Section>
        <div data-tour="address"><Endpoint url={url} /></div>
        {instance && inbox.short && <p className="text-sm text-muted-foreground">There is a longer one too, which works the same: <code className="break-all">{fullInboxUrl(instance.post_base, inbox)}</code></p>}
      </div>

      <div className="flex flex-col gap-4">
        <Section title="Sources" data-tour="sources" action={<Button data-tour="add-source" onClick={() => setAdding(true)}><RiAddLine />Add source</Button>}>Who may post. Anything that matches no source is refused.</Section>
        <Panel>
          {!sources.length
            ? <Row><FieldDescription>No sources yet, so nothing can post.</FieldDescription></Row>
            : (
              <PanelTable head={["Source", "Proves itself with", "Gets category", "Last post", "On", ""]}>
                {sources.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell><Button variant="link" onClick={() => setOpen(s.id)}><SourceIcon type={s.type} />{s.name}</Button></TableCell>
                    <TableCell title={proof(s)}>{proof(s)}{s.key_prefix && <> <code>{s.key_prefix}…</code></>}</TableCell>
                    <TableCell><div className="flex flex-wrap gap-1">{categoriesOfSource(rules, s.id).flatMap((id) => categories.find((c) => c.id === id) ?? []).map((c) => <CategoryChip key={c.id} category={c} />)}{!categoriesOfSource(rules, s.id).length && "None"}</div></TableCell>
                    <TableCell>{s.last_at ? timeAgo(s.last_at) : "Never"}</TableCell>
                    <TableCell><Switch checked={s.enabled} disabled={toggle.isPending} aria-label={`${s.name} on or off`} onCheckedChange={(enabled) => toggle.mutate({ id: s.id, enabled }, { onError: (e) => toast.error(e.message) })} /></TableCell>
                    <TableCell><Button variant="ghost" size="icon-sm" aria-label={`Edit ${s.name}`} title="Edit" onClick={() => setOpen(s.id)}><RiMoreLine /></Button></TableCell>
                  </TableRow>
                ))}
              </PanelTable>
            )}
        </Panel>
      </div>

      <ReadKeys inbox={inbox} keys={keys} />
      {adding && <AddSource inbox={inbox} onClose={() => setAdding(false)} />}
      {editing && <EditSource key={editing.id} inbox={inbox} source={editing} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Keys that list posts from a script. They have nothing to do with sources: they can't post. */
function ReadKeys({ inbox, keys }: { inbox: Inbox; keys: ApiKey[] }) {
  const [fresh, setFresh] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<string | null>(null);
  const base = useInstance().data?.instance.base_url ?? location.origin;
  const create = useApiMutation(() => api<{ api_key: string }>(`/inboxes/${inbox.id}/keys`, { method: "POST", body: { name: `Read key ${keys.length + 1}`, scope: "read" } }), [["inbox"]]);
  const remove = useApiMutation((id: string) => api(`/inboxes/${inbox.id}/keys/${id}`, { method: "DELETE" }), [["inbox"]]);
  const live = keys.filter((k) => !k.revoked_at);
  return (
    <div className="flex flex-col gap-4">
      <Section title="Read posts from a script" action={<Button variant="outline" disabled={create.isPending} onClick={async () => { try { setFresh((await create.mutateAsync(undefined as never)).api_key); } catch (e) { toast.error((e as Error).message); } }}>New read key</Button>}>A read key lists posts, senders' details included. It can't send any.</Section>
      {fresh && <Once title="Read key" value={fresh} label="key" />}
      {live.length > 0 && (
        <Panel>
          {live.map((k) => (
            <Row key={k.id}>
              <About title={<>{k.name} <code>{k.prefix}…</code></>}>Last used {timeAgo(k.last_used_at)}</About>
              <Button variant="ghost" size="icon-sm" aria-label={`Revoke ${k.name}`} onClick={() => setRevoke(k.id)}><RiDeleteBinLine /></Button>
            </Row>
          ))}
          <CodeBlock title="shell" code={`curl '${base}/v1/inbox/${inboxAddress(inbox)}/messages?unread=1&category=Leads' \\\n  -H 'Authorization: Bearer ${fresh ?? "YOUR_READ_KEY"}'`} />
        </Panel>
      )}
      <AlertDialog open={!!revoke} onOpenChange={(o) => !o && setRevoke(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Revoke this key?</AlertDialogTitle><AlertDialogDescription>Anything using it is refused at once.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={async () => { const id = revoke!; setRevoke(null); try { await remove.mutateAsync(id); setFresh(null); toast.success("Key revoked"); } catch (e) { toast.error((e as Error).message); } }}>Revoke</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
