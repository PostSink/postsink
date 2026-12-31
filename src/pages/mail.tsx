import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { RiArchiveLine, RiArrowGoBackLine, RiCheckDoubleLine, RiCloseLine, RiDeleteBinLine, RiInboxLine, RiInboxUnarchiveLine, RiListCheck2, RiMailLine, RiMailOpenLine, RiMoreLine, RiPauseLine, RiPriceTag3Line, RiRefreshLine, RiRestartLine, RiShieldCheckLine, RiSpamLine } from "@remixicon/react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ItemGroup } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MAIL_TITLES } from "@/components/app-sidebar";
import { CategorizeMenu, PickedPane, SimilarDrawer } from "@/components/categorize";
import { MessageRow, MessageSkeletons } from "@/components/message-row";
import { IconAction, MessageReader } from "@/components/message-reader";
import { Welcome } from "@/components/welcome";
import { useGuide } from "@/components/tour";
import { api, countLabel, MAIL_KEYS, useApiMutation, useBox, useInboxes, useInstance, useMessages, type Folder } from "@/lib/api";
import { pathFor, readPath, settingsPath } from "@/lib/scope";
import { cn } from "@/lib/utils";
import type { MessageRecord } from "@shared/types";

/** The tabs above the posts, kept in `?view=`. "unread" is the same list with a filter. */
const TABS = [["inbox", "All"], ["unread", "Unread"]] as const;
type Tab = (typeof TABS)[number][0];

type BulkAction = "read" | "unread" | "delete" | "trash" | "restore" | "spam" | "not_spam" | "archive" | "unarchive";

/** What puts a move back, for the Undo on its toast. */
const UNDO: Partial<Record<BulkAction, BulkAction>> = { trash: "restore", archive: "unarchive", spam: "not_spam" };

/** Where a message's failing relays go, as the replay endpoint names them. `noWebhooks`: the plan doesn't replay a webhook by hand. */
const failingTargets = (m: MessageRecord, noWebhooks = false) => [
  ...(m.forward_status === "failed" ? ["email"] : []),
  ...m.deliveries.flatMap((d) => (d.status === "failed" && d.relay_id && !(noWebhooks && d.type === "webhook") ? [d.relay_id] : [])),
];

/** The whole mail client: the list of posts on the left, the open one on the right (one at a time below 80rem, where both don't fit beside the sidebar). */
export default function MailPage() {
  const { categoryId } = useParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const here = readPath(pathname).view;
  const view = here && here !== "insights" ? here : "messages";
  // Only All Posts and a category have tabs: Starred, Archived, Spam, Trash and Relay failed are already their own places.
  const tabbed = view === "messages";
  const tab: Tab = (tabbed && TABS.find(([v]) => v === params.get("view"))?.[0]) || "inbox";
  const folder: Folder = !tabbed ? view : "inbox";
  const selected = params.get("m");
  const inboxes = useInboxes().data?.inboxes;
  const boxQuery = useBox();
  const box = boxQuery.data;
  const category = box?.categories.find((c) => c.id === categoryId);
  // Which source, kept in `?source=`.
  const source = params.get("source") ?? undefined;

  // Typed into the search box in the top bar (components/top-bar.tsx), which keeps it in `?q=`.
  const search = params.get("q") ?? "";
  const [debounced, setDebounced] = useState(search.trim());
  const unreadOnly = tabbed && tab === "unread";
  useEffect(() => { const t = setTimeout(() => setDebounced(search.trim()), 250); return () => clearTimeout(t); }, [search]);
  // A different folder or category starts from a clean slate (and no stale open message).
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // "Select" mode shows every checkbox.
  const [selecting, setSelecting] = useState(false);
  const [welcoming, setWelcoming] = useState(false);
  const [similar, setSimilar] = useState<MessageRecord[] | null>(null);
  const [confirmBulk, setConfirmBulk] = useState(false);
  // Emptying Trash asks twice, in the button itself: the first press turns it into the confirmation.
  const [armEmpty, setArmEmpty] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const replayRefused = useInstance().data?.instance.refused?.replay;
  useEffect(() => { setPicked(new Set()); setSelecting(false); setArmEmpty(false); }, [pathname]);
  useEffect(() => { setPicked(new Set()); setSelecting(false); }, [tab, source]);

  const filters = useMemo(
    () => ({ category: categoryId, source, folder, unread: unreadOnly || undefined, search: debounced || undefined }),
    [categoryId, source, folder, unreadOnly, debounced],
  );
  const list = useMessages(filters);
  const messages = useMemo(() => list.data?.pages.flatMap((p) => p.messages) ?? [], [list.data]);
  // Nothing may post yet, and nothing has: the first thing to do is add what will.
  const fresh = !!box?.inbox && !box.sources.length && !!inboxes && inboxes.every((i) => i.stats.last_at === null && i.stats.spam === 0);
  // The tour's first guide, once there is something to show it on.
  useGuide("main", !!box && !fresh && !welcoming && !list.isLoading);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { scroller.current?.scrollTo({ top: 0 }); }, [filters]);

  // The list is polled; the counts aren't (see useInboxes). When a newer post turns up, refresh the counts.
  const qc = useQueryClient();
  // Only against the same list as before: another folder or category has another newest post, and nothing new in it.
  const newest = list.isPlaceholderData ? undefined : list.data?.pages[0]?.messages[0]?.created_at;
  const seen = useRef<{ of: typeof filters; at: number } | undefined>(undefined);
  useEffect(() => {
    if (newest === undefined) return;
    if (seen.current?.of === filters && newest > seen.current.at) { void qc.invalidateQueries({ queryKey: ["inboxes"] }); void qc.invalidateQueries({ queryKey: ["inbox"], exact: true }); }
    seen.current = { of: filters, at: newest };
  }, [newest, filters, qc]);
  const unreadTotal = category ? category.unread : (inboxes ?? []).reduce((n, i) => n + i.stats.unread, 0);

  // What stays in the address as a post is opened: the tab, the source, and a search.
  const keep: Record<string, string> = { ...(tab === "inbox" ? {} : { view: tab }), ...(source ? { source } : {}), ...(search ? { q: search } : {}) };
  const open = (id: string | null) => setParams(id ? { ...keep, m: id } : keep, { replace: !id });
  // Beside the list there is room to read, so the first post is open already rather than an empty pane. (On anything narrower the
  // list is the whole width, and stays so until one is picked.)
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 80rem)").matches);
  useEffect(() => {
    const q = window.matchMedia("(min-width: 80rem)");
    const on = () => setWide(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  const go = (change: Record<string, string>) => setParams(Object.fromEntries(Object.entries({ ...keep, ...change }).filter(([, v]) => v)));
  const first = messages[0]?.id;
  useEffect(() => {
    if (wide && !selected && first && !list.isPlaceholderData) setParams({ ...keep, m: first }, { replace: true });
  }, [wide, selected, first, list.isPlaceholderData]); // eslint-disable-line react-hooks/exhaustive-deps
  const markAll = useApiMutation(() => api("/messages/read-all", { method: "POST", body: { category: categoryId } }), MAIL_KEYS);
  const bulk = useApiMutation((v: { ids: string[]; action: BulkAction }) => api<{ count: number }>("/messages/bulk", { method: "POST", body: v }), MAIL_KEYS);
  const empty = useApiMutation(() => api<{ count: number }>("/messages/empty-trash", { method: "POST", body: {} }), MAIL_KEYS);
  const runEmpty = async () => {
    setArmEmpty(false);
    try { const r = await empty.mutateAsync(undefined as never); open(null); toast.success(`${r.count} deleted for good`); } catch (e) { toast.error((e as Error).message); }
  };
  const clear = () => { setPicked(new Set()); setSelecting(false); };
  const runBulk = async (action: BulkAction) => {
    const ids = [...picked];
    try {
      // The server takes at most 200 at a time, so a long selection goes in batches.
      let count = 0;
      for (let i = 0; i < ids.length; i += 200) count += (await bulk.mutateAsync({ ids: ids.slice(i, i + 200), action })).count;
      if (action !== "read" && action !== "unread" && selected && picked.has(selected)) open(null);
      clear();
      const back = UNDO[action];
      const undo = back ? { action: { label: "Undo", onClick: async () => {
        try { for (let i = 0; i < ids.length; i += 200) await bulk.mutateAsync({ ids: ids.slice(i, i + 200), action: back }); } catch (e) { toast.error((e as Error).message); }
      } } } : {};
      if (action === "spam") toast.success(`${count} moved to Spam`, undo);
      else if (action === "not_spam") toast.success(`${count} moved to All Posts`, count < ids.length ? { description: "Failed signature checks stay in Spam." } : undefined);
      else if (action === "archive" || action === "unarchive") toast.success(action === "archive" ? `${ids.length} archived` : `${ids.length} moved to All Posts`, undo);
      else if (action === "trash") toast.success(`${ids.length} moved to Trash`, undo);
      else if (action === "restore") toast.success(`${ids.length} restored`);
      else toast.success(action === "delete" ? `${ids.length} deleted for good` : `${ids.length} marked as ${action}`);
    } catch (e) { toast.error((e as Error).message); }
  };
  /** Sends the picked posts again to just the places they didn't reach, one at a time. */
  const retryPicked = async () => {
    setRetrying(true);
    let sent = 0;
    const problems: string[] = [];
    const chosen = messages.filter((x) => picked.has(x.id));
    // Webhooks the plan won't replay by hand are left to their automatic retries, and said so, rather than tried and refused.
    const skipped = replayRefused ? chosen.filter((m) => failingTargets(m).length > failingTargets(m, true).length).length : 0;
    for (const m of chosen) {
      for (const target_id of failingTargets(m, !!replayRefused)) {
        try {
          const [r] = (await api<{ results: { name: string; success: boolean; error?: string }[] }>(`/messages/${m.id}/replay`, { method: "POST", body: { target_id } })).results;
          if (r.success) sent++; else problems.push(`${r.name}: ${r.error ?? "failed"}`);
        } catch (e) { problems.push((e as Error).message); }
      }
    }
    setRetrying(false);
    clear();
    for (const key of MAIL_KEYS) void qc.invalidateQueries({ queryKey: key });
    if (problems.length) toast.error(`${problems.length} still failing`, { description: problems[0] });
    else if (sent) toast.success(`${sent} sent`, skipped ? { description: `${replayRefused} Webhooks are still retried automatically.` } : undefined);
    else if (skipped) toast.info(replayRefused!, { description: "Webhooks are still retried automatically." });
    else toast.info("Nothing to retry here. Open the post to send it again.");
  };
  const togglePick = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const star = useApiMutation((v: { id: string; starred: boolean }) => api(`/messages/${v.id}`, { method: "PATCH", body: { starred: v.starred } }), [["messages"], ["message"]]); // no count has stars in it

  // Someone landed on a category that was deleted (or a bad link): go back to all posts.
  const refreshing = boxQuery.isFetching;
  useEffect(() => { if (categoryId && box && !category && !refreshing) navigate("/mail", { replace: true }); }, [categoryId, box, category, refreshing, navigate]);

  // Spam, Archived and All used to be tabs here; links to them still work. (All was the same list as Inbox.)
  const oldTab = params.get("view");
  if (oldTab === "spam" || oldTab === "archived") return <Navigate to={pathFor(oldTab, categoryId) + (selected ? `?m=${selected}` : "")} replace />;
  if (oldTab === "all") return <Navigate to={pathFor("messages", categoryId) + (selected ? `?m=${selected}` : "")} replace />;

  const title = category && view !== "messages" ? `${category.name}, ${MAIL_TITLES[view].toLowerCase()}` : (category?.name ?? MAIL_TITLES[view]);
  const readOnly = !!useInstance().data?.instance.read_only;
  const chosen = messages.filter((m) => picked.has(m.id));
  const picking = picked.size > 0 || selecting;
  const idle = bulk.isPending || retrying || picked.size === 0;
  const canFile = !readOnly && folder !== "trash" && folder !== "spam";
  const live = folder !== "spam" && folder !== "trash";
  const selectAll = () => setPicked(new Set(messages.filter((m) => !live || m.status === "received").map((m) => m.id)));

  if (box?.inbox && (fresh || welcoming) && !readOnly && view === "messages" && !category) return <Welcome inbox={box.inbox} onAdding={setWelcoming} />;

  return (
    <div className="grid h-full min-h-0 grid-cols-1 xl:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)]">
      {/* ---- list ---- */}
      <section className={cn("flex min-h-0 flex-col xl:border-r", selected && "hidden xl:flex")} aria-label="Posts" data-tour="messages-list">
        <div className="flex shrink-0 flex-col gap-3.5 border-b p-4">
          {picking ? (
            <div role="toolbar" aria-label="Selected posts" className="flex items-center gap-1">
              <IconAction label="Clear selection" onClick={clear}><RiCloseLine /></IconAction>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{picked.size > 0 ? `${picked.size} selected` : "Select posts"}</span>
              {canFile && <CategorizeMenu picked={chosen} onSimilar={() => setSimilar(chosen)}><Button variant="ghost" size="sm" disabled={idle} data-tour="categorize"><RiPriceTag3Line />Categorize</Button></CategorizeMenu>}
              {folder === "failed" && <IconAction label="Retry" disabled={idle} onClick={() => void retryPicked()}>{retrying ? <Spinner /> : <RiRestartLine />}</IconAction>}
              {folder === "trash" && <IconAction label="Restore" disabled={idle} onClick={() => void runBulk("restore")}><RiArrowGoBackLine /></IconAction>}
              {live && folder !== "archived" && <IconAction label="Archive" disabled={idle} onClick={() => void runBulk("archive")}><RiArchiveLine /></IconAction>}
              {folder === "archived" && <IconAction label="Move to All Posts" disabled={idle} onClick={() => void runBulk("unarchive")}><RiInboxUnarchiveLine /></IconAction>}
              {folder === "spam" && <IconAction label="Not spam" disabled={idle} onClick={() => void runBulk("not_spam")}><RiShieldCheckLine /></IconAction>}
              {folder === "trash"
                ? <IconAction label="Delete forever" disabled={idle} onClick={() => setConfirmBulk(true)}><RiDeleteBinLine /></IconAction>
                : <IconAction label="Move to Trash" disabled={idle} onClick={() => void runBulk("trash")}><RiDeleteBinLine /></IconAction>}
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More" title="More"><RiMoreLine /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-fit">
                  <DropdownMenuItem onSelect={selectAll}><RiListCheck2 />Select all loaded</DropdownMenuItem>
                  {live && <DropdownMenuItem disabled={idle} onSelect={() => void runBulk("read")}><RiMailOpenLine />Mark as read</DropdownMenuItem>}
                  {live && <DropdownMenuItem disabled={idle} onSelect={() => void runBulk("unread")}><RiMailLine />Mark as unread</DropdownMenuItem>}
                  {live && <DropdownMenuItem disabled={idle} onSelect={() => void runBulk("spam")}><RiSpamLine />Mark as spam</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : (
            <div className="flex items-center gap-1">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <h1 className="truncate font-heading text-base font-medium">{title}</h1>
                {tabbed && unreadTotal > 0 && <Badge variant="secondary">{countLabel(unreadTotal)} unread</Badge>}
              </div>
              <IconAction label="Select posts" onClick={() => setSelecting(true)}><RiListCheck2 /></IconAction>
              {tabbed && <IconAction label="Mark all as read" disabled={markAll.isPending || unreadTotal === 0} onClick={async () => { try { await markAll.mutateAsync(undefined as never); toast.success("All marked as read"); } catch (e) { toast.error((e as Error).message); } }}><RiCheckDoubleLine /></IconAction>}
              <IconAction label="Refresh" onClick={() => list.refetch()}>{list.isFetching ? <Spinner /> : <RiRefreshLine />}</IconAction>
            </div>
          )}
          {tabbed && (
            <div className="flex items-center justify-between gap-2">
              <Tabs value={tab} onValueChange={(v) => go({ view: v === "inbox" ? "" : v })}><TabsList aria-label="View">{TABS.map(([v, text]) => <TabsTrigger key={v} value={v}>{text}</TabsTrigger>)}</TabsList></Tabs>
              {!!box?.sources.length && (
                <Select value={source ?? "any"} onValueChange={(v) => go({ source: v === "any" ? "" : v })}>
                  <SelectTrigger aria-label="Source"><SelectValue /></SelectTrigger>
                  <SelectContent align="end"><SelectItem value="any">Any source</SelectItem>{box.sources.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}</SelectContent>
                </Select>
              )}
            </div>
          )}
          {box?.inbox?.status === "paused" && view === "messages" && <Alert><RiPauseLine /><AlertTitle>Paused</AlertTitle><AlertDescription>New posts are turned away. <Link to={settingsPath()}>Resume</Link></AlertDescription></Alert>}
          {(view === "trash" || view === "spam") && (
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">{view === "trash" ? "Deleted for good after 30 days." : "Spam is never relayed."}</p>
              {view === "trash" && messages.length > 0 && !category && (
                <Button variant={armEmpty ? "destructive" : "outline"} size="sm" disabled={empty.isPending} onBlur={() => setArmEmpty(false)} onClick={() => void (armEmpty ? runEmpty() : setArmEmpty(true))}>
                  {armEmpty ? "Confirm: delete all forever" : "Empty Trash"}
                </Button>
              )}
            </div>
          )}
        </div>

        <div ref={scroller} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {list.isLoading && <MessageSkeletons />}
          {list.error && <Alert variant="destructive"><AlertTitle>Couldn't load posts</AlertTitle><AlertDescription>{list.error.message}</AlertDescription></Alert>}
          {messages.length > 0 && (
            <ItemGroup>
              {messages.map((m) => (
                <MessageRow key={m.id} m={m} to={`${pathname}?${new URLSearchParams({ ...keep, m: m.id })}`} active={m.id === selected && !picking} categories={box?.categories ?? []} source={box?.sources.find((s) => s.id === m.source_id)}
                  checked={picked.has(m.id)} selecting={picking} onCheck={() => togglePick(m.id)} onOpen={() => (picking ? togglePick(m.id) : open(m.id))} onStar={() => star.mutate({ id: m.id, starred: !m.starred })} />
              ))}
            </ItemGroup>
          )}
          {!list.isLoading && !list.isPlaceholderData && !list.error && messages.length === 0 && <EmptyState folder={folder} category={category?.name} searching={!!debounced || unreadOnly || !!source} />}
          {list.hasNextPage && <Button variant="outline" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage && <Spinner />}Load older</Button>}
        </div>
      </section>

      <AlertDialog open={confirmBulk} onOpenChange={setConfirmBulk}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete {picked.size} {picked.size === 1 ? "post" : "posts"} for good?</AlertDialogTitle><AlertDialogDescription>They're removed from your database and can't be restored. Email copies that were already sent aren't affected.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => void runBulk("delete")}>Delete forever</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {similar && <SimilarDrawer picked={similar} onClose={() => setSimilar(null)} onDone={() => { setSimilar(null); clear(); }} />}

      {/* ---- reader ---- */}
      <section className={cn("min-h-0 min-w-0", !selected && "hidden xl:block")} aria-label="Post" data-tour="reader">
        {picked.size > 1 && wide
          ? <PickedPane picked={chosen} onSimilar={() => setSimilar(chosen)} />
          : selected
          ? <MessageReader key={selected} id={selected} backLabel={title} onClose={() => open(null)} />
          : <div className="flex h-full"><Empty><EmptyHeader><EmptyMedia variant="icon"><RiInboxLine /></EmptyMedia><EmptyTitle>No post open</EmptyTitle><EmptyDescription>Select a post to read it.</EmptyDescription></EmptyHeader></Empty></div>}
      </section>
    </div>
  );
}

const EMPTY: Record<Folder, [string, string]> = {
  inbox: ["Nothing here yet", "Everything sent to your address shows up here."],
  all: ["Nothing here yet", ""],
  starred: ["No starred posts", "Star a post to find it again quickly."],
  archived: ["Nothing archived", "Archive a post to move it out of All Posts without deleting it."],
  spam: ["No spam", "Posts caught by spam protection land here."],
  trash: ["Trash is empty", "Deleted posts wait here for 30 days, then are deleted for good."],
  failed: ["Nothing failed", "Posts whose email copy or webhook did not go through show up here."],
};

function EmptyState({ folder, category, searching }: { folder: Folder; category?: string; searching: boolean }) {
  const inCategory = !!category && folder === "inbox";
  const [title, text] = searching ? ["No matches", "Try a different search or filter."] : inCategory ? [`Nothing in ${category} yet`, "Put posts here with Categorize, or make a Sort rule that does it for you."] : EMPTY[folder];
  return (
    <Empty>
      <EmptyHeader><EmptyMedia variant="icon"><RiInboxLine /></EmptyMedia><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{text}</EmptyDescription></EmptyHeader>
      {inCategory && !searching && <EmptyContent><Button asChild size="sm" variant="outline"><Link to={settingsPath("rules")}>Open rules</Link></Button></EmptyContent>}
    </Empty>
  );
}
