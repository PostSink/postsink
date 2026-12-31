// Putting posts in categories from the list or the reader. By hand: tick a category and it applies to what is picked. Or by
// likeness: PostSink works out what the picked posts have in common (their source, event, website, sender…) and makes the rule,
// so the next ones are filed too and nobody has to write a condition.

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RiSparklingLine } from "@remixicon/react";
import { toast } from "sonner";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { CategoryField, CategoryList, type On } from "@/components/category";
import { Drawer } from "@/components/inbox/drawer";
import { CheckField, Labelled, SwitchField } from "@/components/settings-panel";
import { api, MAIL_KEYS, useBox, useInstance } from "@/lib/api";
import { applyRule, setCategories } from "@/lib/categories";
import { settingsPath } from "@/lib/scope";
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
      <PopoverContent align={align}>
        <CategoryList autoFocus={window.matchMedia("(min-width: 768px)").matches} on={on} onToggle={(c, to) => void toggle(c, to)} onCreated={(c) => void toggle(c, true)} />
        <Separator />
        <Item asChild size="xs">
          <a href="#similar" onClick={(e) => { e.preventDefault(); setOpen(false); onSimilar(); }}>
            <ItemMedia variant="icon"><RiSparklingLine /></ItemMedia>
            <ItemContent><ItemTitle>Categorize similar posts…</ItemTitle><ItemDescription>{similar.isLoading ? "Comparing…" : line ? `Like these: ${line}` : "This and the next ones like it"}</ItemDescription></ItemContent>
          </a>
        </Item>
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
      footer={<>
        <Button disabled={busy || !chosen.length || !into.length} onClick={() => void save()}>{busy && <Spinner />}Categorize</Button>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
      </>}>
      {isLoading && <Skeleton className="h-28" />}
      {error && <Alert variant="destructive"><AlertTitle>{error.message}</AlertTitle></Alert>}
      {data && (
        <FieldSet>
          <FieldLegend variant="label">{ids.length === 1 ? "What this post has" : "What they have in common"}</FieldLegend>
          <FieldDescription>{!traits.length ? "Nothing that a rule could look for. Pick posts that are more alike, or put these in a category by hand." : traits.length > 1 ? "A post has to match everything ticked." : "Posts with this are put in the category."}</FieldDescription>
          <FieldGroup data-slot="checkbox-group">
            {traits.map((t, i) => <CheckField key={i} title={t.detail} text={t.label[0].toUpperCase() + t.label.slice(1)} checked={chosen.includes(i)} onChange={(v) => setTicked(v ? [...chosen, i].sort((a, b) => a - b) : chosen.filter((x) => x !== i))} />)}
          </FieldGroup>
        </FieldSet>
      )}
      <Labelled group label="Put them in"><CategoryField one label="Category" value={into} onChange={setInto} /></Labelled>
      {traits.length > 0 && (
        <>
          <FieldSet>
            <FieldLegend variant="label">Also caught</FieldLegend>
            <FieldDescription role="status">{!chosen.length ? "Tick at least one" : !others.length ? "No other posts yet" : caught.length ? `${caught.length} of the ${others.length} other recent posts` : "None of the other recent posts. New posts that match will be."}</FieldDescription>
            {caught.length > 0 && <ul className="list-disc pl-4 text-sm">{caught.map((o) => <li key={o.id}>{o.title.replace(tag, "") || "(empty post)"}</li>)}</ul>}
          </FieldSet>
          <SwitchField title="Include posts already here" text="Off: only the ones you picked, and new ones." checked={older} onChange={setOlder} />
        </>
      )}
      <FieldDescription>This makes a Sort rule. You can change it or switch it off under Inbox settings, Rules.</FieldDescription>
    </Drawer>
  );
}

/** Beside the list while several posts are picked: how alike they are, and the way to file all like them. */
export function PickedPane({ picked, onSimilar }: { picked: MessageRecord[]; onSimilar: () => void }) {
  const readOnly = !!useInstance().data?.instance.read_only;
  const { data, isLoading } = useSimilar(picked.map((m) => m.id), !readOnly);
  const line = data ? traitLine(data.traits) : "";
  return (
    <div className="flex h-full">
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{posts(picked.length)} selected</EmptyTitle>
          {!readOnly && <EmptyDescription>{isLoading ? "Looking for what they share…" : line ? `They share: ${line}` : "They have nothing in common that a rule could look for."}</EmptyDescription>}
        </EmptyHeader>
        {!readOnly && line && <EmptyContent><Button onClick={onSimilar}><RiSparklingLine />Categorize similar posts</Button></EmptyContent>}
      </Empty>
    </div>
  );
}
