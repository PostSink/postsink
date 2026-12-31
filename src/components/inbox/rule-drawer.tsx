import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronDown, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { CategoryDot, CategoryField } from "@/components/category";
import { SourceIcon } from "@/components/source-icon";
import { Segmented } from "@/components/segmented";
import { settingsButton, settingsField } from "@/components/settings-panel";
import { Drawer, drawerActions } from "@/components/inbox/drawer";
import type { Target } from "@/components/inbox/targets";
import { useGuide } from "@/components/tour";
import { api, MAIL_KEYS, useApiMutation } from "@/lib/api";
import { applyRule } from "@/lib/categories";
import { cn } from "@/lib/utils";
import { CATEGORY_FIELD, conditionProblem, MAX_CONDITIONS, MAX_MESSAGE, OP_LABELS, RULE_OPS, SOURCE_FIELD, takesList, valued, type Condition, type Rule, type RuleAction, type RuleStage, type RuleTest } from "@shared/rules";
import type { Category, Source } from "@shared/sources";

export interface RuleDraft {
  id: string | null;
  stage: RuleStage;
  name: string;
  match_type: Rule["match_type"];
  conditions: Condition[];
  /** The sources it is for; none means all of them. */
  sources: string[];
  sort: "label" | "spam" | "archive";
  categories: string[];
  /** Once saved, file the posts already here too. */
  older: boolean;
  /** What a check tells the sender. */
  message: string;
  relay: "route_to" | "suppress";
  ids: string[];
  every: boolean;
  confirmed: boolean;
}

const empty = (): Condition => ({ field: "", op: "contains", value: "" });

export const blankRule = (stage: RuleStage, preset: Partial<RuleDraft> = {}): RuleDraft => ({
  id: null, stage, name: "", match_type: "all", conditions: [empty()], sources: [], sort: "label", categories: [], older: true, message: "", relay: "route_to", ids: [], every: false, confirmed: false, ...preset,
});

export function draftOf(r: Rule): RuleDraft {
  const a = r.action;
  return blankRule(r.stage, {
    id: r.id, name: r.name, match_type: r.match_type, conditions: r.conditions.length ? r.conditions : [empty()], sources: r.source_ids, older: false,
    ...(a.type === "label" ? { sort: "label", categories: a.category_ids } : {}),
    ...(a.type === "spam" || a.type === "archive" ? { sort: a.type } : {}),
    ...(a.type === "reject" ? { message: a.message } : {}),
    ...(a.type === "route_to" || a.type === "suppress" ? { relay: a.type, ids: a.target_ids } : {}),
    every: a.type === "suppress" && !!a.all,
    confirmed: r.stage === "drop", // it was confirmed when it was made
  });
}

function actionFrom(d: RuleDraft): RuleAction {
  if (d.stage === "drop") return { type: "drop" };
  if (d.stage === "check") return { type: "reject", message: d.message.trim() };
  if (d.stage === "categorize") return d.sort === "label" ? { type: "label", category_ids: d.categories } : { type: d.sort };
  return d.relay === "suppress" ? { type: "suppress", target_ids: d.every ? [] : d.ids, all: d.every } : { type: "route_to", target_ids: d.ids };
}

const TITLES: Record<RuleStage, string> = { drop: "drop rule", check: "check", categorize: "sort rule", relay: "relay rule" };

/** The draft as it was when typing last paused, so a test isn't asked for on every key. */
function usePaused<T>(value: T, ms = 350): T {
  const [held, setHeld] = useState(value);
  const key = JSON.stringify(value);
  useEffect(() => { const t = setTimeout(() => setHeld(value), ms); return () => clearTimeout(t); }, [key, ms]); // eslint-disable-line react-hooks/exhaustive-deps
  return held;
}

const STAGE_TEXT: Record<RuleStage, string> = { drop: "Stage 1, Drop", check: "Stage 2, Checks", categorize: "Stage 3, Sort", relay: "Stage 4, Relay" };

/** Tick any of a few: which sources a rule is for, or which categories or sources a condition names. */
function Several({ value, onChange, options, none, label, className }: { value: string[]; onChange: (ids: string[]) => void; options: { id: string; name: string; mark: React.ReactNode }[]; none: string; label: string; className?: string }) {
  const names = value.map((id) => options.find((o) => o.id === id)?.name ?? "deleted");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} className={cn(settingsField, "flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-input px-2.5 text-left outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50", className)}>
          <span className={cn("truncate", !value.length && none !== "All sources" && "text-muted-foreground")}>{names.join(", ") || none}</span><ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-72 w-60 gap-0 overflow-y-auto p-1">
        {options.map((o) => (
          <label key={o.id} className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 hover:bg-muted max-md:min-h-11">
            <Checkbox checked={value.includes(o.id)} onCheckedChange={(v) => onChange(v === true ? [...value, o.id] : value.filter((x) => x !== o.id))} />{o.mark}<span className="min-w-0 flex-1 truncate">{o.name}</span>
          </label>
        ))}
        {!options.length && <p className="px-2 py-2 text-xs text-muted-foreground">There are none yet.</p>}
      </PopoverContent>
    </Popover>
  );
}

const field = cn(settingsField, "w-auto min-w-0");
/** The value box sits beside the test on a phone. */
const beside = "max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2 max-sm:w-full";

export function RuleDrawer({ inboxId, initial, targets, sources, categories, onClose }: { inboxId: string; initial: RuleDraft; targets: Target[]; sources: Source[]; categories: Category[]; onClose: () => void }) {
  const [d, setD] = useState(initial);
  /** The condition the field list is open under. */
  const [picking, setPicking] = useState<number | null>(null);
  const set = (p: Partial<RuleDraft>) => setD((x) => ({ ...x, ...p }));
  useGuide("rule-editor");
  const change = (i: number, p: Partial<Condition>) => set({ conditions: d.conditions.map((x, j) => (j === i ? { ...x, ...p } : x)) });

  const fromSources = sources.map((x) => ({ id: x.id, name: x.name, mark: <SourceIcon type={x.type} className="size-3.5 text-muted-foreground" /> }));
  const inCategories = categories.map((x) => ({ id: x.id, name: x.name, mark: <CategoryDot color={x.color} /> }));
  /** The server says which value a post had; for these two fields that is an id. */
  const named = (why: string) => /^meta\.(source|category) /.test(why) ? [...sources, ...categories].reduce((text, x) => text.replaceAll(x.id, x.name), why).replace(/^meta\.(source|category)/, (_, f: string) => (f === "source" ? "Source" : "Category")) : why;
  /** The fields that hold a source or a category are chosen by name, not typed. */
  const byName = (f: string) => (f === CATEGORY_FIELD ? inCategories : f === SOURCE_FIELD ? fromSources : null);

  const asked = usePaused({ match_type: d.match_type, conditions: d.conditions, source_ids: d.sources });
  const test = useQuery({
    queryKey: ["rule-test", inboxId, asked],
    queryFn: () => api<RuleTest>(`/inboxes/${inboxId}/rules/test`, { method: "POST", body: asked }),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const keys = [["rules", inboxId], ...MAIL_KEYS];
  const save = useApiMutation(async () => {
    const body = {
      stage: d.stage, name: d.name.trim(), match_type: d.match_type, conditions: d.match_type === "everything" ? [] : d.conditions, source_ids: d.sources, action: actionFrom(d),
      ...(d.stage === "drop" ? { confirm: d.confirmed } : {}),
    };
    const made = d.id ? (await api(`/inboxes/${inboxId}/rules/${encodeURIComponent(d.id)}`, { method: "PATCH", body }), d.id) : (await api<{ rule: Rule }>(`/inboxes/${inboxId}/rules`, { method: "POST", body })).rule.id;
    return d.stage === "categorize" && d.sort === "label" && d.older ? (await applyRule(inboxId, made)).matched : null;
  }, keys);
  const remove = useApiMutation(() => api(`/inboxes/${inboxId}/rules/${encodeURIComponent(d.id!)}`, { method: "DELETE" }), keys);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { const n = await fn(); toast.success(ok, typeof n === "number" ? { description: `${n.toLocaleString()} ${n === 1 ? "post" : "posts"} already here ${n === 1 ? "matches" : "match"}.` } : undefined); onClose(); } catch (e) { toast.error((e as Error).message); }
  };

  const everything = d.match_type === "everything";
  const ready = everything || (d.conditions.length > 0 && d.conditions.every((x) => !conditionProblem(x)));
  const hasAction = d.stage === "drop" ? d.confirmed : d.stage === "check" || (d.stage === "categorize" && (d.sort !== "label" || d.categories.length > 0)) || (d.relay === "suppress" && d.every) || d.ids.some((id) => targets.some((t) => t.id === id));
  const results = test.data?.results ?? [];
  const unsaved = test.data?.unsaved ?? [];
  const summary = !ready ? "Finish the condition"
    : test.isFetching || !test.data ? "Testing…"
    : !results.length ? ""
    : results.every((r) => r.match === null) ? "Can’t be tested"
    : `${results.filter((r) => r.match).length} of ${results.length} would ${d.stage === "check" ? "be refused" : "match"}`;

  const paths = [
    ...(d.stage === "relay" ? [{ path: CATEGORY_FIELD, sample: "The categories it was put in" }] : []),
    ...(test.data?.fields ?? []).filter((f) => f.path !== SOURCE_FIELD && f.path !== CATEGORY_FIELD),
  ];
  const typed = picking === null ? "" : (d.conditions[picking]?.field.trim().toLowerCase() ?? "");
  const narrowed = paths.filter((f) => f.path.toLowerCase().includes(typed));
  const offered = !typed || paths.some((f) => f.path.toLowerCase() === typed) || !narrowed.length ? paths : narrowed;

  return (
    <Drawer open onClose={onClose} title={`${d.id ? "Edit" : "New"} ${TITLES[d.stage]}`} about={STAGE_TEXT[d.stage]}
      footer={<>
        <div className="max-sm:empty:hidden">{d.id && <Button variant="ghost" className={cn(settingsButton, "text-destructive hover:text-destructive max-sm:px-2")} disabled={remove.isPending} onClick={() => void run(() => remove.mutateAsync(undefined as never), "Rule deleted")}>Delete rule</Button>}</div>
        <div className={drawerActions}>
          <Button variant="outline" className={settingsButton} onClick={onClose}>Cancel</Button>
          <Button className={settingsButton} data-tour="rule-save" disabled={!d.name.trim() || !ready || !hasAction || save.isPending} onClick={() => void run(() => save.mutateAsync(undefined as never), "Rule saved")}>{save.isPending && <Loader2 className="animate-spin" />}Save rule</Button>
        </div>
      </>}>
      <label className="grid gap-1.5 text-xs font-medium" data-tour="rule-name">Name
        <Input className={settingsField} value={d.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder="What is this rule for?" />
      </label>

      <div className="grid gap-1.5" data-tour="rule-sources">
        <span className="text-xs font-medium">Applies to</span>
        <Several label="Applies to" none="All sources" options={fromSources} value={d.sources} onChange={(ids) => set({ sources: ids })} />
        <span className="text-xs text-muted-foreground">Pick one or more sources, or leave it on all.</span>
      </div>

      <div className="flex flex-col gap-2.5" data-tour="rule-when">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">When</h3>
          <Segmented className="max-sm:w-full" label="Match" value={d.match_type} onChange={(match_type) => { set({ match_type }); setPicking(null); }}
            options={d.stage === "relay" || (d.stage === "categorize" && d.sort === "label") ? [["all", "All match"], ["any", "Any matches"], ["everything", "Every post"]] : [["all", "All match"], ["any", "Any matches"]]} />
        </div>
        {everything && <p className="text-xs text-muted-foreground">Matches every post {d.sources.length ? "from these sources" : ""} that gets this far.{d.stage === "relay" && " Posts that were dropped, refused, marked as spam or archived are never relayed."}</p>}
        {!everything && d.conditions.map((x, i) => {
          const problem = x.field.trim() && (x.value || !valued(x.op)) ? conditionProblem(x) : null;
          return (
            <div key={i} className="flex flex-col gap-1.5">
              {i > 0 && <span className="text-center text-xs font-semibold text-muted-foreground sm:hidden">{d.match_type === "any" ? "or" : "and"}</span>}
              <div className="flex flex-wrap gap-1.5 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.5rem] max-sm:gap-2 max-sm:rounded-lg max-sm:border max-sm:bg-muted/60 max-sm:p-2.5">
                <Input className={cn(field, "flex-[2_1_9rem] font-mono text-xs max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-1")} value={x.field} aria-label="Field" placeholder="body.email" autoComplete="off" spellCheck={false} aria-invalid={!!problem}
                  onChange={(e) => { change(i, { field: e.target.value }); setPicking(i); }} onFocus={() => setPicking(i)} onKeyDown={(e) => { if (e.key === "Escape" && picking === i) { e.stopPropagation(); setPicking(null); } }} />
                <Select value={x.op} onValueChange={(op) => change(i, { op: op as Condition["op"] })}>
                  <SelectTrigger className={cn(field, "flex-[1_1_7rem] max-md:h-10! max-sm:row-start-2 max-sm:w-full max-sm:px-2.5", valued(x.op) ? "max-sm:col-start-1" : "max-sm:col-span-3")} aria-label="Operator" onFocus={() => setPicking(null)}><SelectValue /></SelectTrigger>
                  <SelectContent>{RULE_OPS.map((op) => <SelectItem key={op} value={op}>{OP_LABELS[op]}</SelectItem>)}</SelectContent>
                </Select>
                {valued(x.op) && (byName(x.field.trim()) && takesList(x.op)
                  ? <Several className={cn("w-auto flex-[1_1_7rem]", beside)} label="Value" none="Choose" options={byName(x.field.trim())!} value={x.value.split("\n").filter(Boolean)} onChange={(ids) => change(i, { value: ids.join("\n") })} />
                  : takesList(x.op)
                  ? <Textarea className={cn(field, "h-auto max-h-40 min-h-8 flex-[1_1_7rem] field-sizing-fixed resize-none py-[5px] max-md:min-h-10", beside)} rows={Math.min(6, x.value.split("\n").length)} value={x.value} aria-label="Value" placeholder="value" spellCheck={false} onFocus={() => setPicking(null)} onChange={(e) => change(i, { value: e.target.value })} />
                  : <Input className={cn(field, "flex-[1_1_7rem]", beside)} value={x.value} aria-label="Value" placeholder="number" inputMode="numeric" onFocus={() => setPicking(null)} onChange={(e) => change(i, { value: e.target.value })} />)}
                <Button variant="ghost" size="icon" className="text-muted-foreground max-md:size-10 max-sm:col-start-3 max-sm:row-start-1" aria-label="Remove condition" disabled={d.conditions.length === 1} onClick={() => { set({ conditions: d.conditions.filter((_, j) => j !== i) }); setPicking(null); }}><X /></Button>
              </div>
              {problem && <p className="text-xs text-destructive">{problem}</p>}
              {picking === i && paths.length > 0 && (
                <div className="overflow-hidden rounded-lg border bg-card shadow-md">
                  <div className="border-b px-3 py-2 text-xs text-muted-foreground">Fields seen in recent posts</div>
                  <div className="max-h-56 overflow-y-auto">
                    {offered.map((f) => (
                      <button key={f.path} type="button" onClick={() => { change(i, { field: f.path }); setPicking(null); }} className="flex min-h-8 w-full cursor-pointer items-center justify-between gap-4 px-3 py-1 text-left outline-none hover:bg-muted focus-visible:bg-muted">
                        <code className="font-mono text-xs break-all">{f.path}</code>
                        <span className="max-w-[55%] shrink-0 truncate text-xs text-muted-foreground">{f.sample || "(empty)"}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {!everything && <div className="flex flex-wrap gap-2 max-sm:grid max-sm:grid-cols-2">
          <Button variant="outline" className={settingsButton} disabled={d.conditions.length >= MAX_CONDITIONS} onClick={() => { set({ conditions: [...d.conditions, empty()] }); setPicking(null); }}>Add condition</Button>
          <Button variant="ghost" className={cn(settingsButton, "max-sm:border-border")} onClick={() => setPicking(picking === null ? d.conditions.length - 1 : null)}>Browse fields</Button>
        </div>}
        {!everything && picking !== null && test.data && !paths.length && <p className="text-xs text-muted-foreground">No stored posts yet, so there are no fields to choose from. Type one, such as body.email.</p>}
        {!everything && <p className="text-xs text-muted-foreground">One value per line matches any of them, and body.* means any field. A field the post doesn’t have never matches, except with “does not exist” and “is missing or empty”.</p>}
      </div>

      <div className="flex flex-col gap-2.5" data-tour="rule-then">
        <h3 className="font-semibold">Then</h3>
        {d.stage === "drop" && (
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-destructive/60 bg-destructive/6 p-3">
            <Checkbox className="mt-0.5 size-4" checked={d.confirmed} onCheckedChange={(v) => set({ confirmed: v === true })} />
            <span><span className="block font-medium">Discard it</span><span className="text-xs text-muted-foreground">Dropped posts are never saved and cannot be recovered.</span></span>
          </label>
        )}
        {d.stage === "check" && (
          <label className="grid gap-1.5 text-xs font-medium">Turn it away and tell the sender
            <Input className={settingsField} value={d.message} maxLength={MAX_MESSAGE} onChange={(e) => set({ message: e.target.value })} placeholder={'"email" is required'} />
            <span className="text-xs font-normal text-muted-foreground">Sent with a 422 error, which a website form can show to the visitor. A copy is kept in Spam.</span>
          </label>
        )}
        {d.stage === "categorize" && (
          <>
            <Segmented label="What to do" value={d.sort} onChange={(sort) => set({ sort, ...(sort !== "label" && d.match_type === "everything" ? { match_type: "all" as const } : {}) })} options={[["label", "Put in category"], ["spam", "Spam"], ["archive", "Archive"]]} />
            {d.sort === "label" ? (
              <>
                <CategoryField value={d.categories} onChange={(ids) => set({ categories: ids })} />
                <label className="flex cursor-pointer items-center justify-between gap-3 py-1"><span><span className="block font-medium">Include posts already here</span><span className="block text-xs text-muted-foreground">Only adds the category. Nothing is relayed again.</span></span><Switch checked={d.older} onCheckedChange={(older) => set({ older })} aria-label="Include posts already here" /></label>
              </>
            ) : <p className="text-xs text-muted-foreground">{d.sort === "spam" ? "Kept in Spam and never relayed. Move it back if it was a mistake." : "Kept for the record: not unread, and never relayed."}</p>}
          </>
        )}
        {d.stage === "relay" && (
          <>
            <Segmented className="self-start max-sm:self-stretch" label="Relay action" value={d.relay} onChange={(relay) => set({ relay, every: relay === "suppress" && d.every })} options={[["route_to", "Send to"], ["suppress", "Don’t send to"]]} />
            <div className="rounded-lg border px-3 py-1">
              {d.relay === "suppress" && (
                <label className="flex min-h-8 cursor-pointer max-md:min-h-11 items-center gap-2.5"><Checkbox className="size-4" checked={d.every} onCheckedChange={(v) => set({ every: v === true })} /><span className="font-medium">All relays</span></label>
              )}
              {targets.map((t) => {
                const all = d.relay === "suppress" && d.every;
                return (
                  <label key={t.id} className="flex min-h-8 cursor-pointer max-md:min-h-11 items-center gap-2.5">
                    <Checkbox className="size-4" disabled={all} checked={all || d.ids.includes(t.id)} onCheckedChange={(v) => set({ ids: v === true ? [...d.ids, t.id] : d.ids.filter((id) => id !== t.id) })} />
                    <span className="min-w-0 break-all">{t.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{!t.enabled ? "switched off" : t.mode === "all" ? "gets every post" : "only by rule"}</span>
                  </label>
                );
              })}
              {!targets.length && <p className="py-3 text-xs text-muted-foreground">There are no relays yet. Add one on the Relays tab first.</p>}
            </div>
          </>
        )}
      </div>

      <div className="shrink-0 overflow-hidden rounded-lg border" data-tour="rule-test">
        <div className="flex flex-wrap justify-between gap-2 bg-muted px-3 py-2"><span className="font-medium">Test on recent posts</span><span role="status" className="text-xs text-muted-foreground">{summary}</span></div>
        {unsaved.length > 0 && <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">{unsaved.join(", ")} is never saved, so stored posts can’t answer it. The rule still checks it on posts as they arrive.</p>}
        {test.error && <p className="border-t px-3 py-1.5 text-xs text-destructive">{test.error.message}</p>}
        {test.data && !results.length && <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">No stored posts to test on yet.</p>}
        {results.map((r) => {
          const hit = ready && r.match === true;
          return (
            <div key={r.id} className={cn("flex items-center gap-2.5 border-t px-3 py-1.5", ready && r.match === false && "opacity-65")}>
              <span className={cn("size-[7px] shrink-0 rounded-full", hit ? "bg-ok" : "bg-border")} />
              <div className="min-w-0 flex-1"><div className="truncate">{r.title || "(empty post)"}</div>{ready && r.why && <div className="truncate text-xs text-muted-foreground">{named(r.why)}</div>}</div>
              <span className={cn("shrink-0 text-xs font-semibold", hit ? "text-ok" : "text-muted-foreground")}>{!ready ? "" : r.match === null ? "Can’t tell" : d.stage === "check" ? (hit ? "Refused" : "Passes") : hit ? "Matches" : "No"}</span>
            </div>
          );
        })}
      </div>
    </Drawer>
  );
}
