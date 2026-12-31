import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Segmented } from "@/components/segmented";
import { choiceTile, settingsButton, settingsField } from "@/components/settings-panel";
import { Drawer, drawerActions } from "@/components/inbox/drawer";
import type { Target } from "@/components/inbox/targets";
import { useGuide } from "@/components/tour";
import { api, useApiMutation } from "@/lib/api";
import { cn } from "@/lib/utils";
import { conditionProblem, MAX_CONDITIONS, MAX_MESSAGE, OP_LABELS, RULE_OPS, takesList, valued, type Condition, type Rule, type RuleAction, type RuleStage, type RuleTest } from "@shared/rules";

export interface RuleDraft {
  id: string | null;
  stage: RuleStage;
  name: string;
  match_type: Rule["match_type"];
  conditions: Condition[];
  sort: "spam" | "archive";
  /** What a check tells the sender. */
  message: string;
  relay: "route_to" | "suppress";
  ids: string[];
  every: boolean;
  confirmed: boolean;
}

const empty = (): Condition => ({ field: "", op: "contains", value: "" });

export const blankRule = (stage: RuleStage, preset: Partial<RuleDraft> = {}): RuleDraft => ({
  id: null, stage, name: "", match_type: "all", conditions: [empty()], sort: "spam", message: "", relay: "route_to", ids: [], every: false, confirmed: false, ...preset,
});

export function draftOf(r: Rule): RuleDraft {
  const a = r.action;
  return blankRule(r.stage, {
    id: r.id, name: r.name, match_type: r.match_type, conditions: r.conditions.length ? r.conditions : [empty()],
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
  if (d.stage === "categorize") return { type: d.sort };
  return d.relay === "suppress" ? { type: "suppress", target_ids: d.every ? [] : d.ids, all: d.every } : { type: "route_to", target_ids: d.ids };
}

const TITLES: Record<RuleStage, string> = { drop: "drop rule", check: "check", categorize: "spam or archive rule", relay: "relay rule" };

/** The draft as it was when typing last paused, so a test isn't asked for on every key. */
function usePaused<T>(value: T, ms = 350): T {
  const [held, setHeld] = useState(value);
  const key = JSON.stringify(value);
  useEffect(() => { const t = setTimeout(() => setHeld(value), ms); return () => clearTimeout(t); }, [key, ms]); // eslint-disable-line react-hooks/exhaustive-deps
  return held;
}

const field = cn(settingsField, "w-auto min-w-0");
/** The value box sits beside the test on a phone. */
const beside = "max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2 max-sm:w-full";

export function RuleDrawer({ inboxId, initial, targets, onClose }: { inboxId: string; initial: RuleDraft; targets: Target[]; onClose: () => void }) {
  const [d, setD] = useState(initial);
  /** The condition the field list is open under. */
  const [picking, setPicking] = useState<number | null>(null);
  const set = (p: Partial<RuleDraft>) => setD((x) => ({ ...x, ...p }));
  useGuide("rule-editor");
  const change = (i: number, p: Partial<Condition>) => set({ conditions: d.conditions.map((x, j) => (j === i ? { ...x, ...p } : x)) });

  const asked = usePaused({ match_type: d.match_type, conditions: d.conditions });
  const test = useQuery({
    queryKey: ["rule-test", inboxId, asked],
    queryFn: () => api<RuleTest>(`/inboxes/${inboxId}/rules/test`, { method: "POST", body: asked }),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const keys = [["rules", inboxId]];
  const save = useApiMutation(() => {
    const body = {
      stage: d.stage, name: d.name.trim(), match_type: d.match_type, conditions: d.conditions, action: actionFrom(d),
      ...(d.stage === "drop" ? { confirm: d.confirmed } : {}),
    };
    return d.id ? api(`/inboxes/${inboxId}/rules/${encodeURIComponent(d.id)}`, { method: "PATCH", body }) : api(`/inboxes/${inboxId}/rules`, { method: "POST", body });
  }, keys);
  const remove = useApiMutation(() => api(`/inboxes/${inboxId}/rules/${encodeURIComponent(d.id!)}`, { method: "DELETE" }), [...keys, ["inbox", inboxId]]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.success(ok); onClose(); } catch (e) { toast.error((e as Error).message); }
  };

  const everything = d.match_type === "everything";
  const ready = everything || (d.conditions.length > 0 && d.conditions.every((x) => !conditionProblem(x)));
  const hasAction = d.stage === "drop" ? d.confirmed : d.stage === "check" || d.stage === "categorize" || (d.relay === "suppress" && d.every) || d.ids.some((id) => targets.some((t) => t.id === id));
  const results = test.data?.results ?? [];
  const unsaved = test.data?.unsaved ?? [];
  const summary = !ready ? "Finish the condition"
    : test.isFetching || !test.data ? "Testing…"
    : !results.length ? ""
    : results.every((r) => r.match === null) ? "Can’t be tested"
    : `${results.filter((r) => r.match).length} of ${results.length} would ${d.stage === "check" ? "be turned away" : "match"}`;

  const paths = test.data?.fields ?? [];
  const typed = picking === null ? "" : (d.conditions[picking]?.field.trim().toLowerCase() ?? "");
  const narrowed = paths.filter((f) => f.path.toLowerCase().includes(typed));
  const offered = !typed || paths.some((f) => f.path.toLowerCase() === typed) || !narrowed.length ? paths : narrowed;

  return (
    <Drawer open onClose={onClose} title={`${d.id ? "Edit" : "New"} ${TITLES[d.stage]}`}
      footer={<>
        <div className="max-sm:empty:hidden">{d.id && <Button variant="ghost" className={cn(settingsButton, "text-destructive hover:text-destructive max-sm:px-2")} disabled={remove.isPending} onClick={() => void run(() => remove.mutateAsync(undefined as never), "Rule deleted")}>Delete rule</Button>}</div>
        <div className={drawerActions}>
          <Button variant="outline" className={settingsButton} onClick={onClose}>Cancel</Button>
          <Button className={settingsButton} data-tour="rule-save" disabled={!d.name.trim() || !ready || !hasAction || save.isPending} onClick={() => void run(() => save.mutateAsync(undefined as never), "Rule saved")}>{save.isPending && <Loader2 className="animate-spin" />}Save rule</Button>
        </div>
      </>}>
      <label className="flex flex-col gap-1.5 font-medium" data-tour="rule-name">Name
        <Input className={settingsField} value={d.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder="What is this rule for?" />
      </label>

      <div className="flex flex-col gap-2.5" data-tour="rule-when">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">When</h3>
          <Segmented className="max-sm:w-full" label="Match" value={d.match_type} onChange={(match_type) => { set({ match_type }); setPicking(null); }}
            options={d.stage === "relay" ? [["all", "All conditions"], ["any", "Any condition"], ["everything", "Every message"]] : [["all", "All conditions"], ["any", "Any condition"]]} />
        </div>
        {everything && <p className="text-[13px] text-muted-foreground">Matches every message that gets this far. Messages that were dropped, turned away, or marked as spam or archived are never relayed.</p>}
        {!everything && d.conditions.map((x, i) => {
          const problem = x.field.trim() && (x.value || !valued(x.op)) ? conditionProblem(x) : null;
          return (
            <div key={i} className="flex flex-col gap-1.5">
              {i > 0 && <span className="text-center text-[13px] font-semibold text-muted-foreground sm:hidden">{d.match_type === "any" ? "or" : "and"}</span>}
              <div className="flex flex-wrap gap-1.5 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] max-sm:gap-2 max-sm:rounded-xl max-sm:border max-sm:bg-muted/60 max-sm:p-2.5">
                <Input className={cn(field, "flex-[2_1_13rem] font-mono text-[12.5px] max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-1")} value={x.field} aria-label="Field" placeholder="body.email" autoComplete="off" spellCheck={false} aria-invalid={!!problem}
                  onChange={(e) => { change(i, { field: e.target.value }); setPicking(i); }} onFocus={() => setPicking(i)} onKeyDown={(e) => { if (e.key === "Escape" && picking === i) { e.stopPropagation(); setPicking(null); } }} />
                <Select value={x.op} onValueChange={(op) => change(i, { op: op as Condition["op"] })}>
                  <SelectTrigger className={cn(field, "h-11! flex-[1_1_9rem] max-sm:row-start-2 max-sm:w-full max-sm:px-2.5", valued(x.op) ? "max-sm:col-start-1" : "max-sm:col-span-3")} aria-label="Operator" onFocus={() => setPicking(null)}><SelectValue /></SelectTrigger>
                  <SelectContent>{RULE_OPS.map((op) => <SelectItem key={op} value={op}>{OP_LABELS[op]}</SelectItem>)}</SelectContent>
                </Select>
                {valued(x.op) && (takesList(x.op)
                  ? <Textarea className={cn(field, "h-auto max-h-40 min-h-11 flex-[1_1_7rem] field-sizing-fixed resize-none py-2.5", beside)} rows={Math.min(6, x.value.split("\n").length)} value={x.value} aria-label="Value" placeholder="value" spellCheck={false} onFocus={() => setPicking(null)} onChange={(e) => change(i, { value: e.target.value })} />
                  : <Input className={cn(field, "flex-[1_1_7rem]", beside)} value={x.value} aria-label="Value" placeholder="number" inputMode="numeric" onFocus={() => setPicking(null)} onChange={(e) => change(i, { value: e.target.value })} />)}
                <Button variant="ghost" size="icon" className="size-11 text-muted-foreground max-sm:col-start-3 max-sm:row-start-1" aria-label="Remove condition" disabled={d.conditions.length === 1} onClick={() => { set({ conditions: d.conditions.filter((_, j) => j !== i) }); setPicking(null); }}><X /></Button>
              </div>
              {problem && <p className="text-[13px] text-destructive">{problem}</p>}
              {picking === i && paths.length > 0 && (
                <div className="overflow-hidden rounded-xl border bg-card shadow-md">
                  <div className="border-b px-3 py-2 text-[13px] text-muted-foreground">Fields seen in recent messages</div>
                  <div className="max-h-56 overflow-y-auto">
                    {offered.map((f) => (
                      <button key={f.path} type="button" onClick={() => { change(i, { field: f.path }); setPicking(null); }} className="flex min-h-9 w-full cursor-pointer items-center justify-between gap-4 px-3 py-1 text-left outline-none hover:bg-muted focus-visible:bg-muted">
                        <code className="font-mono text-[12.5px] break-all">{f.path}</code>
                        <span className="max-w-[55%] shrink-0 truncate text-[13px] text-muted-foreground">{f.sample || "(empty)"}</span>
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
        {!everything && picking !== null && test.data && !paths.length && <p className="text-[13px] text-muted-foreground">No stored messages yet, so there are no fields to choose from. Type one, such as body.email.</p>}
        {!everything && <p className="text-[13px] text-muted-foreground">One value per line matches any of them, and body.* means any field. A field the message doesn’t have never matches, except with “does not exist” and “is missing or empty”.</p>}
      </div>

      <div className="flex flex-col gap-2.5" data-tour="rule-then">
        <h3 className="font-semibold">Then</h3>
        {d.stage === "drop" && (
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-destructive/60 bg-destructive/6 p-3.5">
            <Checkbox className="mt-0.5 size-[18px]" checked={d.confirmed} onCheckedChange={(v) => set({ confirmed: v === true })} />
            <span><span className="block font-semibold">Discard it</span><span className="text-[13px] text-muted-foreground">Dropped messages are never saved and cannot be recovered.</span></span>
          </label>
        )}
        {d.stage === "check" && (
          <label className="flex flex-col gap-1.5 font-medium">Turn it away and tell the sender
            <Input className={settingsField} value={d.message} maxLength={MAX_MESSAGE} onChange={(e) => set({ message: e.target.value })} placeholder={'"email" is required'} />
            <span className="text-[13px] font-normal text-muted-foreground">Sent with a 422 error, which a website form can show to the visitor. A copy is kept in Spam.</span>
          </label>
        )}
        {d.stage === "categorize" && (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {([["spam", "Mark as spam", "Kept in Spam. Move it back if it was a mistake."], ["archive", "Archive", "Kept for the record. Not spam, not unread."]] as const).map(([v, name, text]) => (
              <button key={v} type="button" aria-pressed={d.sort === v} onClick={() => set({ sort: v })} className={cn(choiceTile(d.sort === v), "px-3.5 py-3")}>
                <span className="block font-semibold">{name}</span><span className="text-[13px] text-muted-foreground">{text}</span>
              </button>
            ))}
          </div>
        )}
        {d.stage === "relay" && (
          <>
            <Segmented className="self-start max-sm:self-stretch" label="Relay action" value={d.relay} onChange={(relay) => set({ relay, every: relay === "suppress" && d.every })} options={[["route_to", "Send to"], ["suppress", "Don’t send to"]]} />
            <div className="rounded-xl border px-3.5 py-1">
              {d.relay === "suppress" && (
                <label className="flex min-h-11 cursor-pointer items-center gap-2.5"><Checkbox className="size-[18px]" checked={d.every} onCheckedChange={(v) => set({ every: v === true })} /><span className="font-semibold">All relays</span></label>
              )}
              {targets.map((t) => {
                const all = d.relay === "suppress" && d.every;
                return (
                  <label key={t.id} className="flex min-h-11 cursor-pointer items-center gap-2.5">
                    <Checkbox className="size-[18px]" disabled={all} checked={all || d.ids.includes(t.id)} onCheckedChange={(v) => set({ ids: v === true ? [...d.ids, t.id] : d.ids.filter((id) => id !== t.id) })} />
                    <span className="min-w-0 break-all">{t.name}</span>
                    <span className="shrink-0 text-[13px] text-muted-foreground">{!t.enabled ? "switched off" : t.mode === "all" ? "gets every message" : "only by rule"}</span>
                  </label>
                );
              })}
              {!targets.length && <p className="py-3 text-[13px] text-muted-foreground">This category has no relays yet. Add one on the Relays tab first.</p>}
            </div>
          </>
        )}
      </div>

      <div className="shrink-0 overflow-hidden rounded-xl border" data-tour="rule-test">
        <div className="flex flex-wrap justify-between gap-2 bg-muted px-3.5 py-3"><span className="font-semibold">Test on recent messages</span><span role="status" className="font-semibold">{summary}</span></div>
        {unsaved.length > 0 && <p className="border-t px-3.5 py-2 text-[13px] text-muted-foreground">{unsaved.join(", ")} is never saved, so stored messages can’t answer it. The rule still checks it on messages as they arrive.</p>}
        {test.error && <p className="border-t px-3.5 py-2 text-[13px] text-destructive">{test.error.message}</p>}
        {test.data && !results.length && <p className="border-t px-3.5 py-2 text-[13px] text-muted-foreground">No stored messages to test on yet.</p>}
        {results.map((r) => {
          const hit = ready && r.match === true;
          return (
            <div key={r.id} className={cn("flex items-center gap-2.5 border-t px-3.5 py-2", ready && r.match === false && "opacity-65")}>
              <span className={cn("size-[7px] shrink-0 rounded-full", hit ? "bg-ok" : "bg-border")} />
              <div className="min-w-0 flex-1"><div className="truncate">{r.title || "(empty message)"}</div>{ready && r.why && <div className="truncate text-[13px] text-muted-foreground">{r.why}</div>}</div>
              <span className={cn("shrink-0 text-xs font-semibold", hit ? "text-ok" : "text-muted-foreground")}>{!ready ? "" : r.match === null ? "Can’t tell" : d.stage === "check" ? (hit ? "Turned away" : "Passes") : hit ? "Matches" : "No"}</span>
            </div>
          );
        })}
      </div>
    </Drawer>
  );
}
