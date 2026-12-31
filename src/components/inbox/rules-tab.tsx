import { Fragment, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, Lock, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Segmented } from "@/components/segmented";
import { CategoryChip } from "@/components/category";
import { Section } from "@/components/inbox/connect-tab";
import { About, choiceTile, Panel, phoneSwitch, Row, settingsButton } from "@/components/settings-panel";
import { blankRule, draftOf, RuleDrawer, type RuleDraft } from "@/components/inbox/rule-drawer";
import { useGuide } from "@/components/tour";
import type { Target } from "@/components/inbox/targets";
import { api, useApiMutation } from "@/lib/api";
import { FIELD_NAMES, namedValues } from "@/lib/categories";
import type { SettingsTab } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { CATEGORY_FIELD, OP_LABELS, RULE_STAGES, valued, type Condition, type Rule, type RuleStage } from "@shared/rules";
import type { Category, Source } from "@shared/sources";
import type { Inbox } from "@shared/types";

const STAGES: { value: RuleStage; name: string; fact: string; help: string }[] = [
  { value: "drop", name: "Drop", fact: "Not saved", help: "Checked top to bottom. The first match discards the post. It is never saved and can't be recovered." },
  { value: "check", name: "Checks", fact: "Refused, told why", help: "Checked top to bottom. A sender who fails is told why, and a copy is kept in Spam." },
  { value: "categorize", name: "Sort", fact: "Category, spam, archive", help: "Every matching category is added. The first spam or archive match wins." },
  { value: "relay", name: "Relay", fact: "Saved, then sent on", help: "Every matching rule applies. “Don’t send” wins over “Send to”." },
];

const c = (field: string, op: Condition["op"], value = ""): Condition => ({ field, op, value });

/** Starting points for the rules people most often write, by stage. */
function presets(inbox: Inbox, stage: RuleStage): [name: string, conditions: Condition[], message?: string][] {
  const email = `body.${inbox.reply_to_field || "email"}`;
  if (stage === "drop") return [
    ["A country", [c("meta.country", "equals")]],
    ["A bot’s user agent", [c("header.user-agent", "contains")]],
  ];
  if (stage === "check") return [
    ["Required field", [c("body.message", "blank")], '"message" is required'],
    ["Not an email address", [c(email, "not_email")], `"${email.slice(5)}" must be a valid email address`],
    ["Too long", [c("body.*", "longer_than", "5000")], "A field is longer than 5000 characters."],
    ["Required header", [c("header.x-request-id", "not_exists")], "The x-request-id header is required."],
  ];
  if (stage === "relay") return [["A category", [c(CATEGORY_FIELD, "equals")]]];
  return [
    ["A word in the message", [c("body.message", "contains")]],
    ["A GitHub event", [c("header.x-github-event", "equals")]],
    ["Blocked words", [c("body.*", "contains")]],
    ["Too many links", [c("meta.links", "gt", "3")]],
    ["Blocked email domains", [c(email, "ends_with")]],
    ["Blocked IP addresses", [c("meta.ip", "equals")]],
  ];
}

/** A list can run to hundreds of lines; a row shows the first few. */
function shown(value: string): string {
  const lines = value.split("\n");
  return lines.length > 5 ? `${lines.slice(0, 5).join(", ")} and ${lines.length - 5} more` : lines.join(", ");
}

function actionOf(rule: Rule, targets: Target[]): { text: string; bad: boolean } {
  const a = rule.action;
  if (a.type === "drop") return { text: "Drop", bad: true };
  if (a.type === "reject") return { text: "Refuse 422", bad: true };
  if (a.type === "spam") return { text: "Spam", bad: true };
  if (a.type === "archive") return { text: "Archive", bad: false };
  if (a.type === "label") return { text: a.category_ids.length ? "" : "No category chosen", bad: false };
  if (a.type === "suppress" && a.all) return { text: "Send nowhere", bad: false };
  const names = targets.filter((t) => a.target_ids.includes(t.id)).map((t) => t.name).join(", ");
  if (!names) return { text: "No relay chosen", bad: false };
  return { text: a.type === "suppress" ? `Not to ${names}` : `Send to ${names}`, bad: false };
}

const badge = (on: boolean) => cn("grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold", on ? "bg-primary text-primary-foreground" : "bg-muted");

const StageName = ({ stage }: { stage: (typeof STAGES)[number] }) => (
  <span className="min-w-0"><span className="block font-medium">{stage.name}</span><span className="block truncate text-xs text-muted-foreground">{stage.fact}</span></span>
);

/** The four stages in one box, for a phone: only one is ever open. */
function StagePicker({ stage, onChange }: { stage: RuleStage; onChange: (stage: RuleStage) => void }) {
  const at = STAGES.findIndex((s) => s.value === stage);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Rule stage" data-tour="rule-stages" className="flex w-full cursor-pointer items-center gap-3 rounded-lg border bg-card px-3 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:border-primary sm:hidden">
        <span className={badge(true)}>{at + 1}</span>
        <StageName stage={STAGES[at]} />
        <ChevronDown className="ml-auto size-[18px] shrink-0" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="p-1">
        <DropdownMenuRadioGroup value={stage} onValueChange={(v) => onChange(v as RuleStage)}>
          {STAGES.map((s, i) => (
            <DropdownMenuRadioItem key={s.value} value={s.value} className="min-h-12 gap-3 px-2.5 data-[state=checked]:bg-tint">
              <span className={badge(stage === s.value)}>{i + 1}</span>
              <StageName stage={s} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const Mono = ({ children }: { children: React.ReactNode }) => <span className="rounded-[5px] bg-muted px-1.5 font-mono text-xs leading-5 text-foreground break-all">{children}</span>;

/** What a rule looks at: which sources, then its conditions. */
function When({ rule: r, sources, categories }: { rule: Rule; sources: Source[]; categories: Category[] }) {
  const from = r.source_ids.map((id) => sources.find((s) => s.id === id)?.name ?? "a removed source");
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-5 text-muted-foreground">
      <span className="rounded-md bg-muted px-1.5 font-medium">{from.length ? from.join(", ") : "All sources"}</span>
      {r.match_type === "everything" && <span>every post</span>}
      {r.conditions.map((x, j) => {
        const names = namedValues(x, sources, categories);
        return (
          <Fragment key={j}>
            <span>{j === 0 ? "when" : r.match_type === "any" ? "or" : "and"}</span>
            {FIELD_NAMES[x.field] ? <span className="font-medium text-foreground">{FIELD_NAMES[x.field]}</span> : <Mono>{x.field}</Mono>}
            <span>{names ? (x.op === "not_equals" ? "is not" : x.op === "equals" ? "is" : OP_LABELS[x.op]) : OP_LABELS[x.op]}</span>
            {valued(x.op) && (names ? <span className="font-medium text-foreground">{names.join(" or ") || "…"}</span> : <Mono>{x.value === "" ? '""' : shown(x.value)}</Mono>)}
          </Fragment>
        );
      })}
    </div>
  );
}

export function RulesTab({ inbox, rules, targets, sources, categories, onTab }: { inbox: Inbox; rules: Rule[]; targets: Target[]; sources: Source[]; categories: Category[]; onTab: (tab: SettingsTab) => void }) {
  // Which stage, kept in `?stage=` so other pages can link to one.
  const [params, setParams] = useSearchParams();
  const stage: RuleStage = RULE_STAGES.find((x) => x === params.get("stage")) ?? "check";
  const setStage = (next: RuleStage) => setParams({ tab: "rules", stage: next }, { replace: true });
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const info = STAGES.find((s) => s.value === stage)!;
  const mine = rules.filter((r) => r.stage === stage);
  useGuide("rules");
  const usual = targets.filter((t) => t.enabled && t.mode === "all").map((t) => t.name).join(", ");

  const keys = [["rules", inbox.id], ["inbox"]];
  const patch = useApiMutation((v: { id: string; body: unknown }) => api(`/inboxes/${inbox.id}/rules/${encodeURIComponent(v.id)}`, { method: "PATCH", body: v.body }), keys);
  const order = useApiMutation((ids: string[]) => api(`/inboxes/${inbox.id}/rules/order`, { method: "PUT", body: { stage, ids } }), keys);
  const settings = useApiMutation((body: unknown) => api(`/inboxes/${inbox.id}`, { method: "PATCH", body }), [["inbox"]]);
  const run = (fn: Promise<unknown>) => fn.catch((e: Error) => toast.error(e.message));

  const move = (at: number, by: number) => {
    const ids = mine.map((r) => r.id);
    [ids[at], ids[at + by]] = [ids[at + by], ids[at]];
    void run(order.mutateAsync(ids));
  };

  return (
    <>
      <StagePicker stage={stage} onChange={setStage} />
      <div data-tour="rule-stages" className="grid gap-2 max-sm:hidden sm:grid-cols-2 lg:grid-cols-4" role="tablist" aria-label="Rule stages, in the order they run">
        {STAGES.map((s, i) => (
          <button key={s.value} type="button" role="tab" aria-selected={stage === s.value} onClick={() => setStage(s.value)} className={cn(choiceTile(stage === s.value), "flex min-w-0 items-center gap-2.5 px-3 py-1.5")}>
            <span className={badge(stage === s.value)}>{i + 1}</span>
            <StageName stage={s} />
          </button>
        ))}
      </div>

      <Section title={info.name} data-tour="rule-stage-help" action={<Button className={settingsButton} data-tour="add-rule" onClick={() => setDraft(blankRule(stage))}><Plus />Add rule</Button>}>{info.help}{stage === "drop" && ` ${inbox.dropped_count.toLocaleString()} dropped so far.`}</Section>
      <Panel key={stage}>
        {stage === "check" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 pr-3 pl-3" data-tour="verify-sender">
            <span className="grid w-6 shrink-0 place-items-center text-muted-foreground"><Lock className="size-3.5" aria-hidden /></span>
            <div className="min-w-0 flex-[1_1_14rem]">
              <p className="font-medium">Verify sender</p>
              <p className="flex flex-wrap items-center gap-1 text-xs leading-5 text-muted-foreground">
                {sources.length ? <>Must match one source: {sources.filter((x) => x.enabled).map((x) => <span key={x.id} className="rounded-md bg-muted px-1.5 font-medium">{x.name}</span>)}</> : "No sources yet, so every post is refused."}
              </p>
            </div>
            <div className="ml-auto flex items-center gap-3">
              <span className="rounded-md bg-destructive/10 px-1.5 text-xs leading-5 font-medium text-destructive">Refuse 401</span>
              <span className="text-xs text-muted-foreground">Always on</span>
              <Button variant="outline" size="sm" className="max-md:h-10" onClick={() => onTab("connect")}>Sources</Button>
            </div>
          </div>
        )}
        {mine.length === 0 && stage !== "check" && <Row className="justify-center py-7 text-muted-foreground">No rules in this stage.</Row>}
        {mine.map((r, i) => {
          const action = actionOf(r, targets);
          return (
            <div key={r.id} data-tour={i === 0 ? "rule-row" : undefined} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 pr-3 pl-3 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto_auto] max-sm:gap-x-2 max-sm:gap-y-2.5 max-sm:py-3">
              <div className="flex min-w-0 flex-[1_1_20rem] items-center gap-3 max-sm:contents">
                {stage === "relay" ? <span className="w-0 max-sm:hidden" /> : (
                  <div className="flex shrink-0 flex-col max-sm:col-start-2 max-sm:row-start-2 max-sm:flex-row max-sm:divide-x max-sm:overflow-hidden max-sm:rounded-lg max-sm:border">
                    <Button variant="ghost" size="icon-xs" className="h-4.5 text-muted-foreground max-sm:size-11 max-sm:rounded-none max-sm:[&_svg]:size-4!" aria-label={`Move ${r.name} up`} disabled={i === 0 || order.isPending} onClick={() => move(i, -1)}><ChevronUp className="max-sm:hidden" /><ArrowUp className="sm:hidden" /></Button>
                    <Button variant="ghost" size="icon-xs" className="h-4.5 text-muted-foreground max-sm:size-11 max-sm:rounded-none max-sm:[&_svg]:size-4!" aria-label={`Move ${r.name} down`} disabled={i === mine.length - 1 || order.isPending} onClick={() => move(i, 1)}><ChevronDown className="max-sm:hidden" /><ArrowDown className="sm:hidden" /></Button>
                  </div>
                )}
                <div className={cn("min-w-0 flex-1 max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-1", !r.enabled && "opacity-50")}>
                  <p className="font-medium break-words">{r.name}</p>
                  <When rule={r} sources={sources} categories={categories} />
                  {r.action.type === "reject" && <div className="mt-0.5 text-xs break-words text-muted-foreground">Sender is told: {r.action.message}</div>}
                </div>
              </div>
              <div className="ml-auto flex items-center gap-3 max-sm:contents">
                <span className="flex max-w-72 flex-wrap justify-end gap-1 max-sm:col-span-full max-sm:row-start-3 max-sm:justify-start">
                  {action.text && <span className={cn("rounded-md px-1.5 text-xs leading-5 font-medium break-words", action.bad ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>{action.text}</span>}
                  {r.action.type === "label" && r.action.category_ids.flatMap((id) => categories.find((x) => x.id === id) ?? []).map((x) => <CategoryChip key={x.id} category={x} />)}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums max-sm:col-start-1 max-sm:row-start-2 max-sm:self-center">{r.hit_count.toLocaleString()} matched</span>
                <Switch className={cn(phoneSwitch, "max-sm:col-start-3 max-sm:row-start-1 max-sm:self-start max-sm:justify-self-end")} checked={r.enabled} onCheckedChange={(enabled) => void run(patch.mutateAsync({ id: r.id, body: { enabled } }))} aria-label={`${r.name} on or off`} />
                <Button variant="outline" size="sm" className="max-md:h-10 max-sm:col-start-3 max-sm:row-start-2" onClick={() => setDraft(draftOf(r))}>Edit</Button>
              </div>
            </div>
          );
        })}
        {stage === "drop" && (
          <Row>
            <About title="What a dropped sender sees" className="flex-[1_1_16rem]">200 keeps bots from learning they were caught.</About>
            <Segmented className="max-sm:w-full" label="Response to dropped messages" value={inbox.drop_response} onChange={(drop_response) => void run(settings.mutateAsync({ drop_response }))} options={[["accept", "200 OK, silently"], ["forbid", "403 Forbidden"]]} />
          </Row>
        )}
        {stage === "relay" && (
          <Row className="rounded-b-[10px] bg-muted/50">
            <div className="min-w-0 flex-[1_1_18rem]"><span className="text-muted-foreground">With no matching rule, a post goes to </span><span className="font-medium break-words">{usual || "no relay"}</span></div>
            <Button variant="ghost" className={cn(settingsButton, "max-sm:w-full max-sm:border-border max-sm:bg-card")} onClick={() => onTab("relays")}>Change in Relays</Button>
          </Row>
        )}
      </Panel>

      <div data-tour="rule-presets" className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:grid-cols-2">
          <span className="text-xs text-muted-foreground max-sm:col-span-2">Start from</span>
          {presets(inbox, stage).map(([name, conditions, message = ""]) => <Button key={name} variant="outline" size="sm" className="max-sm:h-auto max-sm:min-h-10 max-sm:px-2 max-sm:whitespace-normal" onClick={() => setDraft(blankRule(stage, { name, conditions, message }))}>{name}</Button>)}
      </div>

      {draft && <RuleDrawer inboxId={inbox.id} initial={draft} targets={targets} sources={sources} categories={categories} onClose={() => setDraft(null)} />}
    </>
  );
}
