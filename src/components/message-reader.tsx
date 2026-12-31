import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Archive, ArchiveRestore, Check, ChevronLeft, ChevronRight, Clock, Copy, FlaskConical, Globe, KeyRound, MailOpen, Minus, MoreHorizontal, Plus, RotateCcw, ShieldAlert, ShieldCheck, Star, Tag, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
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
import { cn } from "@/lib/utils";
import { SOURCE_LABELS } from "@shared/sources";
import type { DeliveryLog, MessageRecord } from "@shared/types";

const TRASH_DAYS = 30;
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/** A small icon-only button: an action (`onClick`), an in-app link (`to`) or a plain link such as `mailto:` (`href`). */
export function IconAction({ label, onClick, children, disabled, href, to, className }: { label: string; onClick?: () => void; children: React.ReactNode; disabled?: boolean; href?: string; to?: string; className?: string }) {
  const props = { variant: "ghost", size: "icon-sm", title: label, "aria-label": label, className: cn("text-muted-foreground hover:text-foreground max-md:size-11", className) } as const;
  if (to) return <Button {...props} asChild><Link to={to}>{children}</Link></Button>;
  if (href) return <Button {...props} asChild><a href={href}>{children}</a></Button>;
  return <Button {...props} onClick={onClick} disabled={disabled}>{children}</Button>;
}

/** A button of the post's toolbar, with its name beside the icon once there is room for it. */
function Tool({ label, onClick, children, disabled, pressed, className }: { label: string; onClick?: () => void; children: React.ReactNode; disabled?: boolean; pressed?: boolean; className?: string }) {
  return (
    <Button type="button" variant="ghost" className={cn("text-muted-foreground hover:text-foreground max-md:size-11 max-md:px-0", className)} aria-label={label} aria-pressed={pressed} title={label} onClick={onClick} disabled={disabled}>
      {children}<span className="max-md:hidden">{label}</span>
    </Button>
  );
}

/** The reading pane: one post, everything about it above what it says, and what happened to it. */
export function MessageReader({ id, backLabel, onClose }: { id: string; backLabel: string; onClose: () => void }) {
  const { data, isLoading, error } = useMessage(id);
  if (isLoading) return <div className="space-y-4 p-6"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-16" /><Skeleton className="h-40" /></div>;
  if (error || !data?.message) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <p>That post isn't here any more.</p>
        <Button variant="outline" size="sm" onClick={onClose}>Back to the list</Button>
      </div>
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

  const status: { label: string; tone: string } = trashed ? { label: "In Trash", tone: "text-muted-foreground" }
    : spam ? { label: SPAM_LABELS[m.error_code ?? ""] ?? "Spam", tone: "border-destructive/40 text-destructive" }
    : failing ? { label: `${failing} ${failing === 1 ? "relay" : "relays"} failed`, tone: "border-destructive/40 text-destructive" }
    : m.archived ? { label: "Archived", tone: "text-muted-foreground" }
    : rows.length && rows.every((r) => r.state === "sent") ? { label: "Relayed", tone: "border-ok/40 text-ok" }
    : { label: "Stored", tone: "text-muted-foreground" };

  const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const via = ({ api_key: "API key", url_key: "URL key", signature: "Signed webhook", dashboard: "Dashboard" } as Record<string, string>)[m.auth_via ?? ""] ?? (m.source_type ? SOURCE_LABELS[m.source_type] : "Website form");
  const cells: [string, React.ReactNode][] = [
    ["Received", <time className="font-mono text-xs" dateTime={new Date(m.created_at).toISOString()}>{`${new Date(m.created_at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" })} · ${clock(m.created_at)}`}</time>],
    ["Source", <span className="inline-flex min-w-0 items-center gap-1.5"><SourceIcon type={m.source_type} className="size-3.5 shrink-0 text-muted-foreground" />{m.inbox_name}</span>],
    ["Format", FORMAT_LABEL[format]],
    ["Received via", <span className="inline-flex items-center gap-1.5">{m.auth_via === "api_key" || m.auth_via === "url_key" || m.auth_via === "signature" ? <KeyRound className="size-3.5" /> : <Globe className="size-3.5" />}{via}</span>],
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
  const steps: { label: string; sub: string; time?: string; state: "ok" | "bad" }[] = [
    { label: "Received", sub: via, time: clock(m.created_at), state: "ok" },
    spam ? { label: "Checks failed", sub: SPAM_LABELS[m.error_code ?? ""] ?? "Blocked", state: "bad" } : { label: "Checks passed", sub: source ? `Let in as ${source.name}` : "Accepted by the inbox", state: "ok" },
    { label: "Stored", sub: spam ? "Kept in Spam" : trashed ? "In Trash" : m.archived ? "Archived" : "In All Posts", time: clock(m.created_at), state: "ok" },
    ...(!spam && mine.length ? [{ label: "Sorted", sub: mine.map((c) => c.name).join(", "), state: "ok" as const }] : []),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="toolbar" aria-label="Post actions" className="flex h-12 shrink-0 items-center gap-0.5 border-b bg-card px-3 max-md:h-13 max-md:px-1">
        <Button variant="ghost" className="mr-auto h-11 min-w-0 shrink px-2 text-primary hover:text-primary md:hidden" onClick={onClose} aria-label="Back to the list"><ChevronLeft /><span className="truncate">{backLabel}</span></Button>
        {trashed ? (
          <>
            <Tool label="Restore" onClick={() => void restore()} disabled={patch.isPending}><RotateCcw /></Tool>
            <Tool label="Delete forever" className="text-destructive hover:text-destructive" onClick={() => setConfirmDelete(true)}><Trash2 /></Tool>
          </>
        ) : spam ? (
          <>
            {m.error_code !== "invalid_signature" && <Tool label="Not spam" onClick={() => void move({ spam: false }, "Moved to All Posts", { spam: true })} disabled={patch.isPending}><ShieldCheck /></Tool>}
            <Tool label="Move to Trash" onClick={() => void move({ trashed: true }, "Moved to Trash", { trashed: false })} disabled={patch.isPending}><Trash2 /></Tool>
          </>
        ) : (
          <>
            <Tool label={m.starred ? "Remove star" : "Star"} pressed={m.starred} onClick={() => patch.mutate({ starred: !m.starred })}><Star className={m.starred ? "fill-current text-star" : ""} /></Tool>
            {m.archived
              ? <Tool label="Move to All Posts" onClick={() => void move({ archived: false }, "Moved to All Posts", { archived: true })} disabled={patch.isPending}><ArchiveRestore /></Tool>
              : <Tool label="Archive" onClick={() => void move({ archived: true }, "Archived", { archived: false })} disabled={patch.isPending}><Archive /></Tool>}
            {!readOnly && <CategorizeMenu picked={[m]} onSimilar={() => setSimilar(true)} align="start"><Button type="button" variant="ghost" className="text-muted-foreground hover:text-foreground max-md:size-11 max-md:px-0" aria-label="Categorize" title="Categorize"><Tag /><span className="max-md:hidden">Categorize</span></Button></CategorizeMenu>}
            <Tool label="Move to Trash" onClick={() => void move({ trashed: true }, "Moved to Trash", { trashed: false })} disabled={patch.isPending}><Trash2 /></Tool>
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" className="text-muted-foreground hover:text-foreground max-md:size-11 md:ml-auto" aria-label="More actions" title="More actions"><MoreHorizontal /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {!spam && !trashed && <DropdownMenuItem className="max-md:h-11" onSelect={() => { patch.mutate({ read: false }); onClose(); }}><MailOpen />Mark as unread</DropdownMenuItem>}
            {!spam && !trashed && <DropdownMenuItem className="max-md:h-11" onSelect={() => void move({ spam: true }, "Moved to Spam", { spam: false })}><ShieldAlert />Move to Spam</DropdownMenuItem>}
            <DropdownMenuItem className="max-md:h-11" onSelect={() => { void navigator.clipboard.writeText(m.id); toast.success("Post ID copied"); }}><Copy />Copy post ID</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="@container min-h-0 flex-1 overflow-y-auto">
        <article className="from-right mx-auto max-w-[1120px] space-y-6 p-4 md:p-6">
          <header>
            <h2 className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <span className="text-lg leading-6 font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]">{titleOf(m) || "(empty post)"}</span>
              <Badge variant="outline" className={status.tone}>{status.label}</Badge>
              {m.is_test && <Badge variant="outline"><FlaskConical className="size-3" />Test</Badge>}
            </h2>
            {!spam && !trashed && (mine.length > 0 || !readOnly) && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {mine.map((c) => <CategoryChip key={c.id} category={c} onRemove={readOnly ? undefined : () => void removeFrom(c.id)} />)}
                {!readOnly && <CategorizeMenu picked={[m]} onSimilar={() => setSimilar(true)} align="start"><button type="button" className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-md border border-dashed px-1.5 text-[11.5px] font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:h-8 max-md:px-2.5"><Plus className="size-3" />Add category</button></CategorizeMenu>}
              </div>
            )}
          </header>

          {trashed && (
            <Alert><Trash2 /><AlertTitle>In Trash{m.trashed_at ? ` since ${day(m.trashed_at)}` : ""}</AlertTitle>
              <AlertDescription>{m.trashed_at ? `Deleted for good on ${day(m.trashed_at + TRASH_DAYS * 86400_000)}. ` : ""}Restore it to relay it again.</AlertDescription></Alert>
          )}
          {spam && !trashed && (
            <Alert variant="destructive"><ShieldAlert /><AlertTitle>{SPAM_LABELS[m.error_code ?? ""] ?? "Blocked"}: kept in Spam</AlertTitle>
              <AlertDescription>{m.error_code === "invalid_signature" && m.error_message ? `${m.error_message} ` : ""}{hint(m.error_code) ?? m.error_message ?? "This post was rejected by the inbox's spam protection."}{m.error_code === "invalid_signature" || m.error_code === "marked_spam" ? "" : " It was not relayed."}</AlertDescription></Alert>
          )}
          {m.forward_status === "failed" && !trashed && (
            <Alert variant="destructive"><AlertTriangle /><AlertTitle className="font-mono text-xs">{m.forward_error_code ?? "forward_failed"}</AlertTitle>
              <AlertDescription>
                <p>The post is safe here, but the email copy couldn't be sent. {hint(m.forward_error_code) ?? m.forward_error_message}{m.forward_retry_at ? ` It will be retried ${fmtTime(m.forward_retry_at)}.` : ""}</p>
                <Button size="sm" variant="outline" className="mt-2" onClick={() => setRelays(true)}>Open relays</Button>
              </AlertDescription></Alert>
          )}

          <dl className="grid grid-cols-2 gap-x-6 gap-y-3.5 @min-[560px]:grid-cols-3 @min-[900px]:grid-cols-4" aria-label="Post details">
            {cells.map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="mb-0.5 text-xs font-medium text-muted-foreground">{k}</dt>
                <dd className="min-w-0 text-sm [overflow-wrap:anywhere]">{v}</dd>
              </div>
            ))}
          </dl>

          <section aria-label="Delivery trace">
            <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h3 className="font-semibold">Delivery trace</h3>
              <span className="text-xs text-muted-foreground">{spam ? "Nothing was sent anywhere." : trashed ? "Relays are view-only in Trash." : "Open Relays to see each destination and send again."}</span>
            </div>
            <ol className="tl">
              {steps.map((s) => (
                <li key={s.label}>
                  <span aria-hidden className={cn("nd", s.state)}>{s.state === "bad" ? <X className="size-3" strokeWidth={3.2} /> : <Check className="size-3" strokeWidth={3.2} />}</span>
                  <strong className="block font-semibold">{s.label}</strong>
                  <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{s.sub}</span>
                  {s.time && <time className="block font-mono text-xs text-muted-foreground">{s.time}</time>}
                </li>
              ))}
              <li>
                <span aria-hidden className={cn("nd", spam ? "" : failing ? "bad" : allSent ? "ok" : "")}>{spam ? <Minus className="size-3" strokeWidth={3.2} /> : failing ? <X className="size-3" strokeWidth={3.2} /> : allSent ? <Check className="size-3" strokeWidth={3.2} /> : <Clock className="size-3" strokeWidth={3.2} />}</span>
                {spam ? (
                  <><strong className="block font-semibold">Not relayed</strong><span className="block text-xs text-muted-foreground">Spam is never relayed.</span></>
                ) : (
                  <button type="button" onClick={() => setRelays(true)} aria-haspopup="dialog" aria-label={`Relays, ${rows.length}. ${summaryOf(rows) || "None set up"}. Open`} className={cn("-mt-0.5 flex min-h-11 w-full cursor-pointer items-start gap-2 rounded-lg border bg-card py-1.5 pr-2.5 pl-3 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50", failing && "border-destructive/45 bg-destructive/5 hover:bg-destructive/10")}>
                    <span className="min-w-0 flex-1">
                      <strong className="block font-semibold">Relays <Badge variant="outline" className={cn("ml-1", failing && "border-destructive/40 text-destructive")}>{rows.length}</Badge></strong>
                      <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{summaryOf(rows) || "None set up"}</span>
                      {lastTry && <time className="block font-mono text-xs text-muted-foreground">{clock(lastTry)}</time>}
                    </span>
                    <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  </button>
                )}
              </li>
            </ol>
          </section>

          <MessageCard key={m.id} m={m} />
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
