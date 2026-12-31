// Putting posts in categories from the list or the reader. By hand: tick a category and it applies to what is picked. Or by
// likeness: PostSink works out what the picked posts have in common (their source, event, website, sender…) and makes the rule,
// so the next ones are filed too and nobody has to write a condition.

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { CategoryField, CategoryList, type On } from "@/components/category";
import { Drawer, drawerActions } from "@/components/inbox/drawer";
import { settingsButton } from "@/components/settings-panel";
import { api, MAIL_KEYS, useBox, useInstance } from "@/lib/api";
import { applyRule, setCategories } from "@/lib/categories";
import { settingsPath } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { SOURCE_FIELD, type Rule } from "@shared/rules";
import type { Category, CommonTrait, Similar } from "@shared/sources";
import type { MessageRecord } from "@shared/types";

/** The server compares at most this many. */
const COMPARED = 25;

export const useSimilar = (ids: string[], enabled = true) => {
  const asked = [...ids].sort().slice(0, COMPARED);
  return useQuery({ queryKey: ["similar", asked], queryFn: () => api<Similar>("/messages/bulk/similar", { method: "POST", body: { ids: asked } }), enabled: enabled && asked.length > 0, staleTime: 60_000, retry: false });
};

const posts = (n: number) => `${n.toLocaleString()} ${n === 1 ? "post" : "posts"}`;
/** "GitHub · issues": what is ticked to begin with, in a few words. */
export const traitLine = (traits: CommonTrait[]): string => traits.filter((t) => t.suggested).map((t) => t.detail).join(" · ");

/** Categorize, on whatever is picked. `onSimilar` opens the drawer below. */
export function CategorizeMenu({ picked, onSimilar, children, align = "end" }: { picked: MessageRecord[]; onSimilar: () => void; children: React.ReactNode; align?: "start" | "end" }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  /** What was just ticked, until the list says so itself. */
  const [now, setNow] = useState<Record<string, boolean>>({});
  const ids = picked.map((m) => m.id);
  const similar = useSimilar(ids, open);
  useEffect(() => { if (open) setNow({}); }, [open]);

  const on = (id: string): On => {
    if (id in now) return now[id];
    const n = picked.filter((m) => m.categories.includes(id)).length;
    return n === 0 ? false : n === picked.length || "some";
  };
  const toggle = async (c: Category, to: boolean) => {
    setNow((x) => ({ ...x, [c.id]: to }));
    try {
      await setCategories(ids, to ? { add: [c.id] } : { remove: [c.id] });
      await Promise.all(MAIL_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })));
    } catch (e) {
      setNow((x) => { const next = { ...x }; delete next[c.id]; return next; });
      toast.error((e as Error).message);
    }
  };
  const line = similar.data ? traitLine(similar.data.traits) : "";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={!picked.length}>{children}</PopoverTrigger>
      <PopoverContent align={align} className="w-72 gap-0 p-1.5">
        <CategoryList autoFocus={window.matchMedia("(min-width: 768px)").matches} on={on} onToggle={(c, to) => void toggle(c, to)} onCreated={(c) => void toggle(c, true)} />
        <div className="-mx-1.5 my-1.5 border-t" />
        <button type="button" onClick={() => { setOpen(false); onSimilar(); }} className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:bg-muted max-md:min-h-12">
          <Sparkles className="size-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Categorize similar posts…</span>
            <span className="block truncate text-xs text-muted-foreground">{similar.isLoading ? "Comparing…" : line ? `Like these: ${line}` : "This and the next ones like it"}</span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverContent>
    </Popover>
  );
}

/** What the picked posts have in common, which category posts like them go to, and what else that catches. */
export function SimilarDrawer({ picked, onClose, onDone }: { picked: MessageRecord[]; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const box = useBox().data;
  const ids = picked.map((m) => m.id);
  const { data, error, isLoading } = useSimilar(ids);
  /** Which traits are ticked, by place. Null until changed from what is suggested. */
  const [ticked, setTicked] = useState<number[] | null>(null);
  /** The category all of them are in already is the likely answer. */
  const [into, setInto] = useState<string[]>(() => {
    const [first, ...rest] = picked;
    const all = (first?.categories ?? []).filter((id) => rest.every((m) => m.categories.includes(id)));
    return all.length === 1 ? all : [];
  });
  const [older, setOlder] = useState(true);
  const [busy, setBusy] = useState(false);

  const traits = data?.traits ?? [];
  const chosen = ticked ?? traits.flatMap((t, i) => (t.suggested ? [i] : []));
  const others = data?.others ?? [];
  const caught = useMemo(() => (chosen.length ? others.filter((o) => chosen.every((i) => o.has.includes(i))) : []), [others, chosen.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The source's name in front of a title, which "Source" above says already. */
  const tag = /^\[[^\]]+\] /;
  const category = box?.categories.find((c) => c.id === into[0]);

  const save = async () => {
    if (!box?.inbox) return;
    setBusy(true);
    try {
      const using = chosen.map((i) => traits[i]);
      // "From this source" is what a rule is limited to, not one of its conditions.
      const source = using.find((t) => t.condition.field === SOURCE_FIELD && t.condition.op === "equals");
      const conditions = using.filter((t) => t !== source).map((t) => t.condition);
      const { rule } = await api<{ rule: Rule }>(`/inboxes/${box.inbox.id}/rules`, { method: "POST", body: {
        stage: "categorize", name: using.map((t) => t.detail).join(" · ").slice(0, 80), match_type: conditions.length ? "all" : "everything", conditions,
        source_ids: source ? [source.condition.value] : [], action: { type: "label", category_ids: into },
      } });
      await setCategories(ids, { add: into });
      const applied = older ? await applyRule(box.inbox.id, rule.id) : null;
      await Promise.all([...MAIL_KEYS, ["rules"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
      const n = Math.max(applied?.matched ?? 0, ids.length);
      toast.success(`${posts(n)} in ${category?.name ?? "the category"}. New ones like them go there too.`, {
        ...(applied?.more ? { description: "Only the newest 10,000 posts were looked at." } : {}),
        action: { label: "See rule", onClick: () => navigate(`${settingsPath("rules")}&stage=categorize`) },
      });
      onDone();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <Drawer open onClose={onClose} title="Categorize similar posts" about={`Worked out from the ${posts(Math.min(ids.length, COMPARED))} you picked.`}
      footer={<div className={cn(drawerActions, "ml-auto")}>
        <Button variant="outline" className={settingsButton} onClick={onClose}>Cancel</Button>
        <Button className={settingsButton} disabled={busy || !chosen.length || !into.length} onClick={() => void save()}>{busy && <Loader2 className="animate-spin" />}Categorize</Button>
      </div>}>
      <section className="grid gap-2">
        <h3 className="font-semibold">{ids.length === 1 ? "What this post has" : "What they have in common"}</h3>
        {isLoading && <Skeleton className="h-28 rounded-lg" />}
        {error && <p className="text-destructive">{error.message}</p>}
        {data && !traits.length && <p className="rounded-lg border px-3 py-3 text-muted-foreground">Nothing that a rule could look for. Pick posts that are more alike, or put these in a category by hand.</p>}
        {traits.length > 0 && (
          <div className="divide-y rounded-lg border bg-card">
            {traits.map((t, i) => (
              <label key={i} className="flex min-h-10 cursor-pointer items-center gap-2.5 px-3 py-1.5 max-md:min-h-12">
                <Checkbox checked={chosen.includes(i)} onCheckedChange={(v) => setTicked(v === true ? [...chosen, i].sort((a, b) => a - b) : chosen.filter((x) => x !== i))} />
                <span className="w-32 shrink-0 truncate text-muted-foreground first-letter:uppercase">{t.label}</span>
                <span className="min-w-0 flex-1 font-medium break-words">{t.detail}</span>
              </label>
            ))}
          </div>
        )}
        {traits.length > 1 && <p className="text-xs text-muted-foreground">A post has to match everything ticked.</p>}
      </section>

      <section className="grid gap-2">
        <h3 className="font-semibold">Put them in</h3>
        <CategoryField one label="Category" value={into} onChange={setInto} />
      </section>

      {traits.length > 0 && (
        <section className="grid gap-2">
          <h3 className="flex items-baseline justify-between gap-3 font-semibold">Also caught<span role="status" className="text-xs font-normal text-muted-foreground">{!chosen.length ? "Tick at least one" : others.length ? `${caught.length} of the ${others.length} other recent posts` : "No other posts yet"}</span></h3>
          {caught.length > 0 && (
            <ul className="max-h-56 divide-y overflow-y-auto rounded-lg border bg-card">
              {caught.map((o) => <li key={o.id} className="truncate px-3 py-1.5">{o.title.replace(tag, "") || "(empty post)"}</li>)}
            </ul>
          )}
          {chosen.length > 0 && others.length > 0 && caught.length === 0 && <p className="text-xs text-muted-foreground">None of them. New posts that match will be.</p>}
          <label className="flex cursor-pointer items-center justify-between gap-3 py-1">
            <span><span className="block font-medium">Include posts already here</span><span className="block text-xs text-muted-foreground">Off: only the ones you picked, and new ones.</span></span>
            <Switch checked={older} onCheckedChange={setOlder} aria-label="Include posts already here" />
          </label>
        </section>
      )}
      <p className="text-xs text-muted-foreground">This makes a Sort rule. You can change it or switch it off under Inbox settings, Rules.</p>
    </Drawer>
  );
}

/** Beside the list while several posts are picked: how alike they are, and the way to file all like them. */
export function PickedPane({ picked, onSimilar }: { picked: MessageRecord[]; onSimilar: () => void }) {
  const readOnly = !!useInstance().data?.instance.read_only;
  const { data, isLoading } = useSimilar(picked.map((m) => m.id), !readOnly);
  const line = data ? traitLine(data.traits) : "";
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center">
      <p className="font-semibold">{posts(picked.length)} selected</p>
      {!readOnly && (
        <>
          <p className="max-w-sm text-pretty text-muted-foreground">{isLoading ? "Looking for what they share…" : line ? <>They share: <span className="font-medium text-foreground">{line}</span></> : "They have nothing in common that a rule could look for."}</p>
          {line && <Button className="mt-3" onClick={onSimilar}><Sparkles />Categorize similar posts</Button>}
        </>
      )}
    </div>
  );
}
