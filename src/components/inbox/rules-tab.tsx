import { Fragment, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Segmented } from "@/components/segmented";
import { About, choiceTile, headRow, Panel, phoneSwitch, Row, settingsButton } from "@/components/settings-panel";
import { AccessRule } from "@/components/inbox/access-rule";
import { blankRule, draftOf, RuleDrawer, type RuleDraft } from "@/components/inbox/rule-drawer";
import { useGuide } from "@/components/tour";
import type { Target } from "@/components/inbox/targets";
import { api, useApiMutation } from "@/lib/api";
import { cn } from "@/lib/utils";
import { OP_LABELS, valued, type Condition, type Rule, type RuleStage } from "@shared/rules";
import type { Inbox } from "@shared/types";

const STAGES: { value: RuleStage; name: string; fact: string; title: string; help: string }[] = [
  { value: "drop", name: "Drop", fact: "Not saved, not counted", title: "Drop before saving", help: "Checked top to bottom. The first match discards the message." },
  { value: "check", name: "Checks", fact: "Sender is told why", title: "Checks", help: "Checked top to bottom. The first match turns the message away, tells the sender why and keeps a copy in Spam." },
  { value: "categorize", name: "Spam & archive", fact: "Saved, not relayed", title: "Spam and archive", help: "Checked top to bottom. The first match decides." },
  { value: "relay", name: "Relay", fact: "Saved, then sent on", title: "Relay routing", help: "Every matching rule applies. “Don’t send” wins over “Send to”." },
];

const c = (field: string, op: Condition["op"], value = ""): Condition => ({ field, op, value });

/** Starting points for the rules people most often write, by stage. */
function presets(inbox: Inbox, stage: RuleStage): [name: string, conditions: Condition[], message?: string][] {
  const trap = `body.${inbox.honeypot_field || "website"}`;
  const email = `body.${inbox.reply_to_field || "email"}`;
  if (stage === "drop") return [
    inbox.mode === "browser"
      ? ["Spam trap", [c(trap, "exists"), c(trap, "not_equals")]]
      : ["Missing header", [c("header.x-webhook-token", "not_exists")]],
    ["A country", [c("meta.country", "equals")]],
    ["A bot’s user agent", [c("header.user-agent", "contains")]],
  ];
  if (stage === "check") return [
    ["Required field", [c("body.message", "blank")], '"message" is required'],
    ["Not an email address", [c(email, "not_email")], `"${email.slice(5)}" must be a valid email address`],
    ["Too long", [c("body.*", "longer_than", "5000")], "A field is longer than 5000 characters."],
    ["Required header", [c("header.x-request-id", "not_exists")], "The x-request-id header is required."],
  ];
  if (stage === "categorize") return [
    ["Blocked words", [c("body.*", "contains")]],
    ["Too many links", [c("meta.links", "gt", "3")]],
    ["Blocked email domains", [c(email, "ends_with")]],
    ["Blocked IP addresses", [c("meta.ip", "equals")]],
  ];
  return [];
}

/** A list can run to hundreds of lines; a row shows the first few. */
function shown(value: string): string {
  const lines = value.split("\n");
  return lines.length > 5 ? `${lines.slice(0, 5).join(", ")} and ${lines.length - 5} more` : lines.join(", ");
}

function actionOf(rule: Rule, targets: Target[]): { text: string; bad: boolean } {
  const a = rule.action;
  if (a.type === "drop") return { text: "Drop", bad: true };
  if (a.type === "reject") return { text: "Turn away", bad: true };
  if (a.type === "spam") return { text: "Spam", bad: true };
  if (a.type === "archive") return { text: "Archive", bad: false };
  if (a.type === "suppress" && a.all) return { text: "Send nowhere", bad: false };
  const names = targets.filter((t) => a.target_ids.includes(t.id)).map((t) => t.name).join(", ");
  if (!names) return { text: "No relay chosen", bad: false };
  return { text: a.type === "suppress" ? `Not to ${names}` : `Send to ${names}`, bad: false };
}

const badge = (on: boolean) => cn("grid size-[26px] shrink-0 place-items-center rounded-full text-[13px] font-semibold", on ? "bg-primary text-primary-foreground" : "bg-muted");

const StageName = ({ stage }: { stage: (typeof STAGES)[number] }) => (
  <span className="min-w-0"><span className="block font-semibold">{stage.name}</span><span className="block text-[13px] text-muted-foreground">{stage.fact}</span></span>
);

/** The four stages in one box, for a phone: only one is ever open. */
function StagePicker({ stage, onChange }: { stage: RuleStage; onChange: (stage: RuleStage) => void }) {
  const at = STAGES.findIndex((s) => s.value === stage);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Rule stage" data-tour="rule-stages" className="flex w-full cursor-pointer items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:border-primary sm:hidden">
        <span className={badge(true)}>{at + 1}</span>
        <StageName stage={STAGES[at]} />
        <ChevronDown className="ml-auto size-[18px] shrink-0" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="rounded-xl p-1.5">
        <DropdownMenuRadioGroup value={stage} onValueChange={(v) => onChange(v as RuleStage)}>
          {STAGES.map((s, i) => (
            <DropdownMenuRadioItem key={s.value} value={s.value} className="min-h-14 gap-3 rounded-[10px] px-2.5 data-[state=checked]:bg-tint">
              <span className={badge(stage === s.value)}>{i + 1}</span>
              <StageName stage={s} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const Mono = ({ children }: { children: React.ReactNode }) => <span className="rounded-md bg-muted px-1.5 font-mono text-[12.5px] break-all">{children}</span>;

export function RulesTab({ inbox, rules, targets, onRelays }: { inbox: Inbox; rules: Rule[]; targets: Target[]; onRelays: () => void }) {
  const form = inbox.mode === "browser";
  // A website form opens on Drop, where who can post is.
  const [stage, setStage] = useState<RuleStage>(form ? "drop" : "categorize");
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const info = STAGES.find((s) => s.value === stage)!;
  const mine = rules.filter((r) => r.stage === stage);
  useGuide("rules");
  const usual = targets.filter((t) => t.enabled && t.mode === "all").map((t) => t.name).join(", ");

  const keys = [["rules", inbox.id], ["inbox", inbox.id]];
  const patch = useApiMutation((v: { id: string; body: unknown }) => api(`/inboxes/${inbox.id}/rules/${encodeURIComponent(v.id)}`, { method: "PATCH", body: v.body }), keys);
  const order = useApiMutation((ids: string[]) => api(`/inboxes/${inbox.id}/rules/order`, { method: "PUT", body: { stage, ids } }), keys);
  const settings = useApiMutation((body: unknown) => api(`/inboxes/${inbox.id}`, { method: "PATCH", body }), [["inbox", inbox.id]]);
  const run = (fn: Promise<unknown>) => fn.catch((e: Error) => toast.error(e.message));

  const move = (at: number, by: number) => {
    const ids = mine.map((r) => r.id);
    [ids[at], ids[at + by]] = [ids[at + by], ids[at]];
    void run(order.mutateAsync(ids));
  };

  return (
    <>
      <StagePicker stage={stage} onChange={setStage} />
      <div data-tour="rule-stages" className="grid gap-2.5 max-sm:hidden sm:grid-cols-2 xl:grid-cols-4" role="tablist" aria-label="Rule stages, in the order they run">
        {STAGES.map((s, i) => (
          <button key={s.value} type="button" role="tab" aria-selected={stage === s.value} onClick={() => setStage(s.value)} className={cn(choiceTile(stage === s.value), "flex items-start gap-3 px-4 py-3.5")}>
            <span className={badge(stage === s.value)}>{i + 1}</span>
            <StageName stage={s} />
          </button>
        ))}
      </div>

      <Panel key={stage}>
        <Row className={headRow} data-tour="rule-stage-help">
          <About heading title={info.title} className="flex-[1_1_20rem]">{info.help}</About>
          <Button className={settingsButton} data-tour="add-rule" onClick={() => setDraft(blankRule(stage))}>Add rule</Button>
        </Row>
        {stage === "drop" && (
          <Row className="gap-y-1 bg-destructive/6 py-3">
            <span className="font-medium text-destructive">Dropped messages are never saved and cannot be recovered.</span>
            <span className="text-[13px] text-muted-foreground">{inbox.dropped_count.toLocaleString()} dropped so far</span>
          </Row>
        )}
        {stage === "drop" && form && <AccessRule inbox={inbox} Mono={Mono} />}
        {mine.length === 0 && !(stage === "drop" && form) && <Row className="text-muted-foreground">No rules in this stage.</Row>}
        {mine.map((r, i) => {
          const action = actionOf(r, targets);
          return (
            <div key={r.id} data-tour={i === 0 ? "rule-row" : undefined} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3.5 pr-4 pl-3 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto_auto] max-sm:gap-x-2 max-sm:gap-y-3 max-sm:pl-4">
              <div className="flex min-w-0 flex-[1_1_20rem] items-center gap-3 max-sm:contents">
                {stage === "relay" ? <span className="w-2 max-sm:hidden" /> : (
                  <div className="flex shrink-0 flex-col max-sm:col-start-2 max-sm:row-start-2 max-sm:flex-row max-sm:divide-x max-sm:overflow-hidden max-sm:rounded-[10px] max-sm:border">
                    <Button variant="ghost" size="icon-xs" className="max-sm:size-11 max-sm:rounded-none max-sm:[&_svg]:size-4!" aria-label={`Move ${r.name} up`} disabled={i === 0 || order.isPending} onClick={() => move(i, -1)}><ChevronUp className="max-sm:hidden" /><ArrowUp className="sm:hidden" /></Button>
                    <Button variant="ghost" size="icon-xs" className="max-sm:size-11 max-sm:rounded-none max-sm:[&_svg]:size-4!" aria-label={`Move ${r.name} down`} disabled={i === mine.length - 1 || order.isPending} onClick={() => move(i, 1)}><ChevronDown className="max-sm:hidden" /><ArrowDown className="sm:hidden" /></Button>
                  </div>
                )}
                <div className={cn("min-w-0 flex-1 max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-1", !r.enabled && "opacity-50")}>
                  <div className={cn("flex flex-wrap items-center gap-2", stage === "relay" && "max-sm:flex-col max-sm:items-start max-sm:gap-1")}>
                    <span className="font-semibold break-words">{r.name}</span>
                    <span className={cn("rounded-full border px-2.5 py-0.5 text-xs font-medium", action.bad && "text-destructive")}>{action.text}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground">
                    {r.match_type === "everything" && <span>Every message</span>}
                    {r.conditions.map((x, j) => (
                      <Fragment key={j}>
                        <span>{j === 0 ? "When" : r.match_type === "any" ? "or" : "and"}</span>
                        <Mono>{x.field}</Mono>
                        <span>{OP_LABELS[x.op]}</span>
                        {valued(x.op) && <Mono>{x.value === "" ? '""' : shown(x.value)}</Mono>}
                      </Fragment>
                    ))}
                  </div>
                  {r.action.type === "reject" && <div className="mt-0.5 text-[13px] break-words text-muted-foreground">Sender is told: {r.action.message}</div>}
                </div>
              </div>
              <div className="ml-auto flex items-center gap-4 max-sm:contents">
                <span className="text-[13px] text-muted-foreground tabular-nums max-sm:col-start-1 max-sm:row-start-2 max-sm:self-center">{r.hit_count.toLocaleString()} matched</span>
                <Switch className={cn(phoneSwitch, "max-sm:col-start-3 max-sm:row-start-1 max-sm:self-start max-sm:justify-self-end")} checked={r.enabled} onCheckedChange={(enabled) => void run(patch.mutateAsync({ id: r.id, body: { enabled } }))} aria-label={`${r.name} on or off`} />
                <Button variant="outline" className={cn(settingsButton, "max-sm:col-start-3 max-sm:row-start-2")} onClick={() => setDraft(draftOf(r))}>Edit</Button>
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
          <Row className="rounded-b-2xl bg-muted/50">
            <div className="min-w-0 flex-[1_1_18rem]"><span className="text-muted-foreground">With no matching rule, a message goes to </span><span className="font-semibold break-words">{usual || "no relay"}</span></div>
            <Button variant="ghost" className={cn(settingsButton, "max-sm:w-full max-sm:border-border max-sm:bg-card")} onClick={onRelays}>Change in Relays</Button>
          </Row>
        )}
      </Panel>

      {stage !== "relay" && (
        <div data-tour="rule-presets" className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:grid-cols-2">
          <span className="text-muted-foreground max-sm:col-span-2">Start from</span>
          {presets(inbox, stage).map(([name, conditions, message = ""]) => <Button key={name} variant="outline" className={cn(settingsButton, "max-sm:h-auto max-sm:min-h-11 max-sm:px-2 max-sm:whitespace-normal max-sm:even:last:col-span-2")} onClick={() => setDraft(blankRule(stage, { name, conditions, message }))}>{name}</Button>)}
        </div>
      )}

      {draft && <RuleDrawer inboxId={inbox.id} initial={draft} targets={targets} onClose={() => setDraft(null)} />}
    </>
  );
}
