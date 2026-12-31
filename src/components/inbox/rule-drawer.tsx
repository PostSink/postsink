import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { RiArrowDownSLine, RiCloseLine } from "@remixicon/react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Command, CommandGroup, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CategoryDot, CategoryField } from "@/components/category";
import { SourceIcon } from "@/components/source-icon";
import { Segmented } from "@/components/segmented";
import { CheckField, Labelled, SwitchField } from "@/components/settings-panel";
import { Drawer } from "@/components/inbox/drawer";
import type { Target } from "@/components/inbox/targets";
import { useGuide } from "@/components/tour";
import { api, MAIL_KEYS, useApiMutation } from "@/lib/api";
import { applyRule } from "@/lib/categories";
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
function Several({ value, onChange, options, none, label }: { value: string[]; onChange: (ids: string[]) => void; options: { id: string; name: string; mark: React.ReactNode }[]; none: string; label: string }) {
  const names = value.map((id) => options.find((o) => o.id === id)?.name ?? "deleted");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button type="button" variant="outline" aria-label={`${label}: ${names.join(", ") || none}`}>{names.length > 2 ? `${names.length} chosen` : names.join(", ") || none}<RiArrowDownSLine data-icon="inline-end" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {options.map((o) => <DropdownMenuCheckboxItem key={o.id} checked={value.includes(o.id)} onSelect={(e) => e.preventDefault()} onCheckedChange={(v) => onChange(v ? [...value, o.id] : value.filter((x) => x !== o.id))}>{o.mark}{o.name}</DropdownMenuCheckboxItem>)}
        {!options.length && <DropdownMenuLabel>There are none yet.</DropdownMenuLabel>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RuleDrawer({ inboxId, initial, targets, sources, categories, onClose }: { inboxId: string; initial: RuleDraft; targets: Target[]; sources: Source[]; categories: Category[]; onClose: () => void }) {
  const [d, setD] = useState(initial);
  /** The condition the field list is open under. */
  const [picking, setPicking] = useState<number | null>(null);
  const set = (p: Partial<RuleDraft>) => setD((x) => ({ ...x, ...p }));
  useGuide("rule-editor");
  const change = (i: number, p: Partial<Condition>) => set({ conditions: d.conditions.map((x, j) => (j === i ? { ...x, ...p } : x)) });

  const fromSources = sources.map((x) => ({ id: x.id, name: x.name, mark: <SourceIcon type={x.type} /> }));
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
        <Button data-tour="rule-save" disabled={!d.name.trim() || !ready || !hasAction || save.isPending} onClick={() => void run(() => save.mutateAsync(undefined as never), "Rule saved")}>{save.isPending && <Spinner />}Save rule</Button>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        {d.id && <Button variant="destructive" disabled={remove.isPending} onClick={() => void run(() => remove.mutateAsync(undefined as never), "Rule deleted")}>Delete rule</Button>}
      </>}>
      <Labelled label="Name" data-tour="rule-name"><Input value={d.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder="What is this rule for?" /></Labelled>
      <Labelled group label="Applies to" data-tour="rule-sources" help="Pick one or more sources, or leave it on all."><Several label="Applies to" none="All sources" options={fromSources} value={d.sources} onChange={(ids) => set({ sources: ids })} /></Labelled>

      <FieldSet data-tour="rule-when">
        <FieldLegend>When</FieldLegend>
        {/* A fieldset is never narrower than what is in it, so the choices are kept from counting: they scroll instead. */}
        <div className="w-0 min-w-full"><Segmented label="Match" value={d.match_type} onChange={(match_type) => { set({ match_type }); setPicking(null); }}
          options={d.stage === "relay" || (d.stage === "categorize" && d.sort === "label") ? [["all", "All match"], ["any", "Any matches"], ["everything", "Every post"]] : [["all", "All match"], ["any", "Any matches"]]} /></div>
        {everything && <FieldDescription>Matches every post {d.sources.length ? "from these sources" : ""} that gets this far.{d.stage === "relay" && " Posts that were dropped, refused, marked as spam or archived are never relayed."}</FieldDescription>}
        {!everything && d.conditions.map((x, i) => {
          const problem = x.field.trim() && (x.value || !valued(x.op)) ? conditionProblem(x) : null;
          return (
            <Field key={i} data-invalid={!!problem || undefined}>
              {i > 0 && <FieldSeparator>{d.match_type === "any" ? "or" : "and"}</FieldSeparator>}
              <InputGroup>
                <InputGroupInput value={x.field} aria-label="Field" placeholder="body.email" autoComplete="off" spellCheck={false} aria-invalid={!!problem}
                  onChange={(e) => { change(i, { field: e.target.value }); setPicking(i); }} onFocus={() => setPicking(i)} onKeyDown={(e) => { if (e.key === "Escape" && picking === i) { e.stopPropagation(); setPicking(null); } }} />
                {d.conditions.length > 1 && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label="Remove condition" onClick={() => { set({ conditions: d.conditions.filter((_, j) => j !== i) }); setPicking(null); }}><RiCloseLine /></InputGroupButton></InputGroupAddon>}
              </InputGroup>
              {picking === i && paths.length > 0 && (
                <Command shouldFilter={false}>
                  <CommandList><CommandGroup heading="Fields seen in recent posts">
                    {offered.map((f) => <CommandItem key={f.path} value={f.path} onSelect={() => { change(i, { field: f.path }); setPicking(null); }}><code>{f.path}</code><CommandShortcut>{(f.sample || "(empty)").slice(0, 24)}</CommandShortcut></CommandItem>)}
                  </CommandGroup></CommandList>
                </Command>
              )}
              <Select value={x.op} onValueChange={(op) => change(i, { op: op as Condition["op"] })}>
                <SelectTrigger aria-label="Operator" onFocus={() => setPicking(null)}><SelectValue /></SelectTrigger>
                <SelectContent>{RULE_OPS.map((op) => <SelectItem key={op} value={op}>{OP_LABELS[op]}</SelectItem>)}</SelectContent>
              </Select>
              {valued(x.op) && (byName(x.field.trim()) && takesList(x.op)
                ? <Several label="Value" none="Choose" options={byName(x.field.trim())!} value={x.value.split("\n").filter(Boolean)} onChange={(ids) => change(i, { value: ids.join("\n") })} />
                : takesList(x.op)
                ? <Textarea value={x.value} aria-label="Value" placeholder="value" spellCheck={false} onFocus={() => setPicking(null)} onChange={(e) => change(i, { value: e.target.value })} />
                : <Input value={x.value} aria-label="Value" placeholder="number" inputMode="numeric" onFocus={() => setPicking(null)} onChange={(e) => change(i, { value: e.target.value })} />)}
              {problem && <FieldError>{problem}</FieldError>}
            </Field>
          );
        })}
        {!everything && (
          <>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={d.conditions.length >= MAX_CONDITIONS} onClick={() => { set({ conditions: [...d.conditions, empty()] }); setPicking(null); }}>Add condition</Button>
              <Button variant="ghost" size="sm" onClick={() => setPicking(picking === null ? d.conditions.length - 1 : null)}>Browse fields</Button>
            </div>
            {picking !== null && test.data && !paths.length && <FieldDescription>No stored posts yet, so there are no fields to choose from. Type one, such as body.email.</FieldDescription>}
            <FieldDescription>One value per line matches any of them, and body.* means any field. A field the post doesn’t have never matches, except with “does not exist” and “is missing or empty”.</FieldDescription>
          </>
        )}
      </FieldSet>

      <FieldSet data-tour="rule-then">
        <FieldLegend>Then</FieldLegend>
        {d.stage === "drop" && <CheckField title="Discard it" text="Dropped posts are never saved and cannot be recovered." checked={d.confirmed} onChange={(confirmed) => set({ confirmed })} />}
        {d.stage === "check" && <Labelled label="Turn it away and tell the sender" help="Sent with a 422 error, which a website form can show to the visitor. A copy is kept in Spam."><Input value={d.message} maxLength={MAX_MESSAGE} onChange={(e) => set({ message: e.target.value })} placeholder={'"email" is required'} /></Labelled>}
        {d.stage === "categorize" && (
          <>
            <div className="w-0 min-w-full"><Segmented label="What to do" value={d.sort} onChange={(sort) => set({ sort, ...(sort !== "label" && d.match_type === "everything" ? { match_type: "all" as const } : {}) })} options={[["label", "Put in category"], ["spam", "Spam"], ["archive", "Archive"]]} /></div>
            {d.sort === "label" ? (
              <>
                <CategoryField value={d.categories} onChange={(ids) => set({ categories: ids })} />
                <SwitchField title="Include posts already here" text="Only adds the category. Nothing is relayed again." checked={d.older} onChange={(older) => set({ older })} />
              </>
            ) : <FieldDescription>{d.sort === "spam" ? "Kept in Spam and never relayed. Move it back if it was a mistake." : "Kept for the record: not unread, and never relayed."}</FieldDescription>}
          </>
        )}
        {d.stage === "relay" && (
          <>
            <div className="w-0 min-w-full"><Segmented label="Relay action" value={d.relay} onChange={(relay) => set({ relay, every: relay === "suppress" && d.every })} options={[["route_to", "Send to"], ["suppress", "Don’t send to"]]} /></div>
            <FieldGroup data-slot="checkbox-group">
              {d.relay === "suppress" && <CheckField title="All relays" checked={d.every} onChange={(every) => set({ every })} />}
              {targets.map((t) => {
                const all = d.relay === "suppress" && d.every;
                return <CheckField key={t.id} title={t.name} text={!t.enabled ? "switched off" : t.mode === "all" ? "gets every post" : "only by rule"} disabled={all} checked={all || d.ids.includes(t.id)} onChange={(v) => set({ ids: v ? [...d.ids, t.id] : d.ids.filter((id) => id !== t.id) })} />;
              })}
            </FieldGroup>
            {!targets.length && <FieldDescription>There are no relays yet. Add one on the Relays tab first.</FieldDescription>}
          </>
        )}
      </FieldSet>

      <Card size="sm" data-tour="rule-test">
        <CardHeader><CardTitle>Test on recent posts</CardTitle><CardDescription role="status">{summary}</CardDescription></CardHeader>
        <CardContent>
          {unsaved.length > 0 && <FieldDescription>{unsaved.join(", ")} is never saved, so stored posts can’t answer it. The rule still checks it on posts as they arrive.</FieldDescription>}
          {test.error && <FieldError>{test.error.message}</FieldError>}
          {test.data && !results.length && <FieldDescription>No stored posts to test on yet.</FieldDescription>}
          <ItemGroup>
            {results.map((r) => {
              const hit = ready && r.match === true;
              return (
                <Item key={r.id} role="listitem" size="xs">
                  <ItemContent><ItemTitle>{r.title || "(empty post)"}</ItemTitle>{ready && r.why && <ItemDescription>{named(r.why)}</ItemDescription>}</ItemContent>
                  {ready && <ItemActions><Badge variant={hit ? "default" : "outline"}>{r.match === null ? "Can’t tell" : d.stage === "check" ? (hit ? "Refused" : "Passes") : hit ? "Matches" : "No"}</Badge></ItemActions>}
                </Item>
              );
            })}
          </ItemGroup>
        </CardContent>
      </Card>
    </Drawer>
  );
}
