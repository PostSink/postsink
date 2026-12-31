import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { RiAddLine, RiAlertLine, RiArchiveLine, RiArrowGoBackLine, RiArrowLeftSLine, RiCheckLine, RiCloseLine, RiDeleteBinLine, RiFileCopyLine, RiFlaskLine, RiGlobalLine, RiInboxUnarchiveLine, RiKeyLine, RiMailOpenLine, RiMoreLine, RiPriceTag3Line, RiShieldCheckLine, RiSpamLine, RiStarFill, RiStarLine, RiTimeLine } from "@remixicon/react";
import { toast } from "sonner";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableRow } from "@/components/ui/table";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CopyButton } from "@/components/copy-button";
import { CategorizeMenu, SimilarDrawer } from "@/components/categorize";
import { CategoryChip } from "@/components/category";
import { SourceIcon } from "@/components/source-icon";
import { MessageCard } from "@/components/message-card";
import { RelayDrawer } from "@/components/relay-drawer";
import { api, fmtTime, MAIL_KEYS, useApiMutation, useBox, useInbox, useInstance, useMessage } from "@/lib/api";
import { HINTS, SPAM_LABELS } from "@/lib/hints";
import { setCategories } from "@/lib/categories";
import { FORMAT_LABEL, formatOf, titleOf } from "@/lib/message";
import { relaysOf, summaryOf } from "@/lib/relays";
import { SOURCE_LABELS } from "@shared/sources";
import type { DeliveryLog, MessageRecord } from "@shared/types";

const TRASH_DAYS = 30;
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/** A small icon-only button: an action (`onClick`), an in-app link (`to`) or a plain link such as `mailto:` (`href`). */
export function IconAction({ label, onClick, children, disabled, href, to }: { label: string; onClick?: () => void; children: React.ReactNode; disabled?: boolean; href?: string; to?: string }) {
  const props = { variant: "ghost", size: "icon-sm", title: label, "aria-label": label} as const;
  if (to) return <Button {...props} asChild><Link to={to}>{children}</Link></Button>;
  if (href) return <Button {...props} asChild><a href={href}>{children}</a></Button>;
  return <Button {...props} onClick={onClick} disabled={disabled}>{children}</Button>;
}

/** A button of the post's toolbar, with its name beside the icon once there is room for it. */
function Tool({ label, children, ...props }: { label: string } & Omit<React.ComponentProps<typeof Button>, "className">) {
  return <Button type="button" variant="ghost" size="sm" aria-label={label} title={label} {...props}>{children}<span className="hidden lg:inline">{label}</span></Button>;
}

/** The reading pane: one post, everything about it above what it says, and what happened to it. */
export function MessageReader({ id, backLabel, onClose }: { id: string; backLabel: string; onClose: () => void }) {
  const { data, isLoading, error } = useMessage(id);
  if (isLoading) return <div className="space-y-4 p-6"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-16" /><Skeleton className="h-40" /></div>;
  if (error || !data?.message) {
    return (
      <div className="flex h-full"><Empty>
        <EmptyHeader><EmptyTitle>That post isn't here any more.</EmptyTitle></EmptyHeader>
        <EmptyContent><Button variant="outline" size="sm" onClick={onClose}>Back to the list</Button></EmptyContent>
      </Empty></div>
    );
  }
  return <Reader m={data.message} log={data.delivery_log ?? []} backLabel={backLabel} onClose={onClose} />;
}

function Reader({ m, log, backLabel, onClose }: { m: MessageRecord; log: DeliveryLog[]; backLabel: string; onClose: () => void }) {
  const id = m.id;
  const qc = useQueryClient();
  const box = useBox().data;
  const source = box?.sources.find((x) => x.id === m.source_id);
  const mine = (box?.categories ?? []).filter((c) => m.categories.includes(c.id));
  const [similar, setSimilar] = useState(false);
  const detail = useInbox(m.inbox_id).data;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [relays, setRelays] = useState(false);

  const patch = useApiMutation((body: { read?: boolean; starred?: boolean; spam?: boolean; archived?: boolean; trashed?: boolean }) => api(`/messages/${id}`, { method: "PATCH", body }), MAIL_KEYS);
  const del = useApiMutation(() => api(`/messages/${id}`, { method: "DELETE" }), MAIL_KEYS);

  // Opening a message reads it, once per message (so "Mark as unread" isn't immediately undone).
  const readFor = useRef<string | null>(null);
  const instance = useInstance().data?.instance;
  useEffect(() => {
    if (instance && !instance.read_only && m.status === "received" && !m.read && !m.trashed && readFor.current !== m.id) {
      readFor.current = m.id;
      patch.mutate({ read: true });
    }
  }, [m.id, m.read, !!instance]); // eslint-disable-line react-hooks/exhaustive-deps

  const removeFrom = async (categoryId: string) => {
    try { await setCategories([id], { remove: [categoryId] }); await Promise.all(MAIL_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey }))); } catch (e) { toast.error((e as Error).message); }
  };

  const readOnly = !!instance?.read_only;
  const spam = m.status !== "received";
  const trashed = m.trashed;
  const format = formatOf(m);
  const hint = (code: string | null) => (code ? HINTS[code] : undefined);
  const managed = !!useInstance().data?.instance.email.managed;
  const rows = relaysOf(m, detail?.inbox, detail?.destinations ?? [], log, managed);
  const failing = rows.filter((r) => r.state === "failed").length;

  // A move says so, and can be taken back.
  const move = async (body: { spam?: boolean; archived?: boolean; trashed?: boolean }, done: string, back: typeof body) => {
    try {
      await patch.mutateAsync(body);
      toast.success(done, { action: { label: "Undo", onClick: () => api(`/messages/${id}`, { method: "PATCH", body: back }).then(() => Promise.all(MAIL_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })))).catch((e: Error) => toast.error(e.message)) } });
      onClose();
    } catch (e) { toast.error((e as Error).message); }
  };
  const restore = async () => { try { await patch.mutateAsync({ trashed: false }); toast.success("Restored"); onClose(); } catch (e) { toast.error((e as Error).message); } };

  const status: { label: string; tone: "outline" | "secondary" | "destructive" } = trashed ? { label: "In Trash", tone: "outline" }
    : spam ? { label: SPAM_LABELS[m.error_code ?? ""] ?? "Spam", tone: "destructive" }
    : failing ? { label: `${failing} ${failing === 1 ? "relay" : "relays"} failed`, tone: "destructive" }
    : m.archived ? { label: "Archived", tone: "outline" }
    : rows.length && rows.every((r) => r.state === "sent") ? { label: "Relayed", tone: "secondary" }
    : { label: "Stored", tone: "outline" };

  const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const via = ({ api_key: "API key", url_key: "URL key", signature: "Signed webhook", dashboard: "Dashboard" } as Record<string, string>)[m.auth_via ?? ""] ?? (m.source_type ? SOURCE_LABELS[m.source_type] : "Website form");
  const cells: [string, React.ReactNode][] = [
    ["Received", <time className="font-mono text-xs" dateTime={new Date(m.created_at).toISOString()}>{`${new Date(m.created_at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" })} · ${clock(m.created_at)}`}</time>],
    ["Source", <span className="inline-flex min-w-0 items-center gap-1.5"><SourceIcon type={m.source_type} className="size-3.5 shrink-0 text-muted-foreground" />{m.inbox_name}</span>],
    ["Format", FORMAT_LABEL[format]],
    ["Received via", <span className="inline-flex items-center gap-1.5">{m.auth_via === "api_key" || m.auth_via === "url_key" || m.auth_via === "signature" ? <RiKeyLine className="size-3.5" /> : <RiGlobalLine className="size-3.5" />}{via}</span>],
    ["Post ID", <span className="flex items-center gap-1"><span className="min-w-0 font-mono text-xs break-all">{m.id}</span><CopyButton value={m.id} label="post ID" /></span>],
    ...(m.headers?.["content-type"] ? [["Content type", <span className="font-mono text-xs break-all">{m.headers["content-type"]}</span>] as [string, React.ReactNode]] : []),
    ...(m.event ? [["Event", <span className="font-mono text-xs break-all">{m.event}</span>] as [string, React.ReactNode]] : []),
    ...(m.origin ? [["Website", <span className="break-all">{m.origin}</span>] as [string, React.ReactNode]] : []),
    ...(m.country ? [["Country", m.country] as [string, React.ReactNode]] : []),
    ...(m.visitor_hash ? [["Visitor", <span className="font-mono text-xs break-all">{m.visitor_hash}</span>] as [string, React.ReactNode]] : []),
    ...(m.email_id ? [["Email ID", <span className="font-mono text-xs break-all">{m.email_id}</span>] as [string, React.ReactNode]] : []),
  ];

  const lastTry = log.length ? Math.max(...log.map((l) => l.created_at)) : null;
  const allSent = rows.length > 0 && rows.every((r) => r.state === "sent");
  const steps: { label: string; sub: string; time?: string; state: "ok" | "bad" | "wait" }[] = [
    { label: "Received", sub: via, time: clock(m.created_at), state: "ok" },
    spam ? { label: "Checks failed", sub: SPAM_LABELS[m.error_code ?? ""] ?? "Blocked", state: "bad" } : { label: "Checks passed", sub: source ? `Let in as ${source.name}` : "Accepted by the inbox", state: "ok" },
    { label: "Stored", sub: spam ? "Kept in Spam" : trashed ? "In Trash" : m.archived ? "Archived" : "In All Posts", time: clock(m.created_at), state: "ok" },
    ...(!spam && mine.length ? [{ label: "Sorted", sub: mine.map((c) => c.name).join(", "), state: "ok" as const }] : []),
    spam ? { label: "Not relayed", sub: "Spam is never relayed.", state: "wait" } : { label: "Relays", sub: summaryOf(rows) || "None set up", time: lastTry ? clock(lastTry) : undefined, state: failing ? "bad" : allSent ? "ok" : "wait" },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="toolbar" aria-label="Post actions" className="flex shrink-0 items-center gap-1 border-b p-4">
        <div className="min-w-0 flex-1 md:hidden"><Button variant="ghost" size="sm" onClick={onClose} aria-label="Back to the list"><RiArrowLeftSLine />{backLabel}</Button></div>
        {trashed ? (
          <>
            <Tool label="Restore" onClick={() => void restore()} disabled={patch.isPending}><RiArrowGoBackLine /></Tool>
            <Tool label="Delete forever" variant="destructive" onClick={() => setConfirmDelete(true)}><RiDeleteBinLine /></Tool>
          </>
        ) : spam ? (
          <>
            {m.error_code !== "invalid_signature" && <Tool label="Not spam" onClick={() => void move({ spam: false }, "Moved to All Posts", { spam: true })} disabled={patch.isPending}><RiShieldCheckLine /></Tool>}
            <Tool label="Move to Trash" onClick={() => void move({ trashed: true }, "Moved to Trash", { trashed: false })} disabled={patch.isPending}><RiDeleteBinLine /></Tool>
          </>
        ) : (
          <>
            <Tool label={m.starred ? "Remove star" : "Star"} aria-pressed={m.starred} onClick={() => patch.mutate({ starred: !m.starred })}>{m.starred ? <RiStarFill /> : <RiStarLine />}</Tool>
            {m.archived
              ? <Tool label="Move to All Posts" onClick={() => void move({ archived: false }, "Moved to All Posts", { archived: true })} disabled={patch.isPending}><RiInboxUnarchiveLine /></Tool>
              : <Tool label="Archive" onClick={() => void move({ archived: true }, "Archived", { archived: false })} disabled={patch.isPending}><RiArchiveLine /></Tool>}
            {!readOnly && <CategorizeMenu picked={[m]} onSimilar={() => setSimilar(true)} align="start"><Tool label="Categorize"><RiPriceTag3Line /></Tool></CategorizeMenu>}
            <Tool label="Move to Trash" onClick={() => void move({ trashed: true }, "Moved to Trash", { trashed: false })} disabled={patch.isPending}><RiDeleteBinLine /></Tool>
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="More actions" title="More actions"><RiMoreLine /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-fit">
            {!spam && !trashed && <DropdownMenuItem onSelect={() => { patch.mutate({ read: false }); onClose(); }}><RiMailOpenLine />Mark as unread</DropdownMenuItem>}
            {!spam && !trashed && <DropdownMenuItem onSelect={() => void move({ spam: true }, "Moved to Spam", { spam: false })}><RiSpamLine />Move to Spam</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => { void navigator.clipboard.writeText(m.id); toast.success("Post ID copied"); }}><RiFileCopyLine />Copy post ID</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <article className="flex flex-col gap-4 p-4">
          <header className="flex flex-col gap-2">
            <h2 className="font-heading text-base font-medium break-words">{titleOf(m) || "(empty post)"}</h2>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={status.tone}>{status.label}</Badge>
              {m.is_test && <Badge variant="outline"><RiFlaskLine />Test</Badge>}
              {!spam && !trashed && mine.map((c) => <CategoryChip key={c.id} category={c} onRemove={readOnly ? undefined : () => void removeFrom(c.id)} />)}
              {!spam && !trashed && !readOnly && <CategorizeMenu picked={[m]} onSimilar={() => setSimilar(true)} align="start"><Button type="button" variant="outline" size="xs"><RiAddLine />Add category</Button></CategorizeMenu>}
            </div>
          </header>

          {trashed && (
            <Alert><RiDeleteBinLine /><AlertTitle>In Trash{m.trashed_at ? ` since ${day(m.trashed_at)}` : ""}</AlertTitle>
              <AlertDescription>{m.trashed_at ? `Deleted for good on ${day(m.trashed_at + TRASH_DAYS * 86400_000)}. ` : ""}Restore it to relay it again.</AlertDescription></Alert>
          )}
          {spam && !trashed && (
            <Alert variant="destructive"><RiSpamLine /><AlertTitle>{SPAM_LABELS[m.error_code ?? ""] ?? "Blocked"}: kept in Spam</AlertTitle>
              <AlertDescription>{m.error_code === "invalid_signature" && m.error_message ? `${m.error_message} ` : ""}{hint(m.error_code) ?? m.error_message ?? "This post was rejected by the inbox's spam protection."}{m.error_code === "invalid_signature" || m.error_code === "marked_spam" ? "" : " It was not relayed."}</AlertDescription></Alert>
          )}
          {m.forward_status === "failed" && !trashed && (
            <Alert variant="destructive"><RiAlertLine /><AlertTitle>{m.forward_error_code ?? "forward_failed"}</AlertTitle>
              <AlertDescription>
                <p>The post is safe here, but the email copy couldn't be sent. {hint(m.forward_error_code) ?? m.forward_error_message}{m.forward_retry_at ? ` It will be retried ${fmtTime(m.forward_retry_at)}.` : ""}</p>
                </AlertDescription><AlertAction><Button size="sm" variant="outline" onClick={() => setRelays(true)}>Open relays</Button></AlertAction></Alert>
          )}

          <MessageCard key={m.id} m={m} />

          <Card>
            <CardHeader><CardTitle>Details</CardTitle></CardHeader>
            <CardContent><Table aria-label="Post details"><TableBody>{cells.map(([k, v]) => <TableRow key={k}><TableHead scope="row">{k}</TableHead><TableCell>{v}</TableCell></TableRow>)}</TableBody></Table></CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Delivery trace</CardTitle>
              <CardDescription>{spam ? "Nothing was sent anywhere." : trashed ? "Relays are view-only in Trash." : "Open Relays to see each destination and send again."}</CardDescription>
              {!spam && <CardAction><Button type="button" variant="outline" size="sm" aria-haspopup="dialog" onClick={() => setRelays(true)}>Relays<Badge variant={failing ? "destructive" : "secondary"}>{rows.length}</Badge></Button></CardAction>}
            </CardHeader>
            <CardContent>
              <ItemGroup>
                {steps.map((s) => (
                  <Item key={s.label} role="listitem" size="xs">
                    <ItemMedia variant="icon">{s.state === "bad" ? <RiCloseLine /> : s.state === "wait" ? <RiTimeLine /> : <RiCheckLine />}</ItemMedia>
                    <ItemContent><ItemTitle>{s.label}</ItemTitle><ItemDescription>{s.sub}</ItemDescription></ItemContent>
                    {s.time && <ItemActions><time className="text-xs text-muted-foreground">{s.time}</time></ItemActions>}
                  </Item>
                ))}
              </ItemGroup>
            </CardContent>
          </Card>
        </article>
      </div>

      {similar && <SimilarDrawer picked={[m]} onClose={() => setSimilar(false)} onDone={() => setSimilar(false)} />}
      <RelayDrawer open={relays} onClose={() => setRelays(false)} m={m} inbox={detail?.inbox} destinations={detail?.destinations ?? []} log={log} />

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete this post for good?</AlertDialogTitle><AlertDialogDescription>It's removed from your database and can't be restored. An email copy that was already sent isn't affected.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={async () => { try { await del.mutateAsync(undefined as never); toast.success("Deleted for good"); onClose(); } catch (e) { toast.error((e as Error).message); } }}>Delete forever</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
