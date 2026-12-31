import { Fragment, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { RiAddLine, RiArrowDownLine, RiArrowUpLine, RiMoreLine, RiPencilLine } from "@remixicon/react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldContent, FieldDescription, FieldTitle } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Segmented } from "@/components/segmented";
import { CategoryChip } from "@/components/category";
import { Section } from "@/components/inbox/connect-tab";
import { About, Panel, Row } from "@/components/settings-panel";
import { blankRule, draftOf, RuleDrawer, type RuleDraft } from "@/components/inbox/rule-drawer";
import { useGuide } from "@/components/tour";
import type { Target } from "@/components/inbox/targets";
import { api, useApiMutation } from "@/lib/api";
import { FIELD_NAMES, namedValues } from "@/lib/categories";
import type { SettingsTab } from "@/lib/scope";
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

/** What a rule looks at: which sources, then its conditions. */
function When({ rule: r, sources, categories }: { rule: Rule; sources: Source[]; categories: Category[] }) {
  const from = r.source_ids.map((id) => sources.find((s) => s.id === id)?.name ?? "a removed source");
  return (
    <FieldDescription>
      {from.length ? from.join(", ") : "All sources"}{r.match_type === "everything" && ", every post"}
      {r.conditions.map((x, j) => {
        const names = namedValues(x, sources, categories);
        return (
          <Fragment key={j}>
            {" "}{j === 0 ? "when" : r.match_type === "any" ? "or" : "and"} {FIELD_NAMES[x.field] ?? <code>{x.field}</code>}{" "}
            {names ? (x.op === "not_equals" ? "is not" : x.op === "equals" ? "is" : OP_LABELS[x.op]) : OP_LABELS[x.op]}
            {valued(x.op) && <> {names ? names.join(" or ") || "…" : <code>{x.value === "" ? '""' : shown(x.value)}</code>}</>}
          </Fragment>
        );
      })}
    </FieldDescription>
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
      <div data-tour="rule-stages"><Segmented label="Rule stages, in the order they run" value={stage} onChange={setStage} options={STAGES.map((x, i) => [x.value, `${i + 1}. ${x.name}`] as const)} /></div>

      <Section title={info.name} data-tour="rule-stage-help" action={<Button data-tour="add-rule" onClick={() => setDraft(blankRule(stage))}><RiAddLine />Add rule</Button>}>{info.help}{stage === "drop" && ` ${inbox.dropped_count.toLocaleString()} dropped so far.`}</Section>
      <Panel key={stage}>
        {stage === "check" && (
          <Row data-tour="verify-sender">
            <FieldContent>
              <FieldTitle>Verify sender<Badge variant="destructive">Refuse 401</Badge></FieldTitle>
              <FieldDescription>{sources.length ? `Always on. Must match one source: ${sources.filter((x) => x.enabled).map((x) => x.name).join(", ")}.` : "No sources yet, so every post is refused."}</FieldDescription>
            </FieldContent>
            <Button variant="outline" size="sm" onClick={() => onTab("connect")}>Sources</Button>
          </Row>
        )}
        {mine.length === 0 && stage !== "check" && <Row><FieldDescription>No rules in this stage.</FieldDescription></Row>}
        {mine.map((r, i) => {
          const action = actionOf(r, targets);
          return (
            <Row key={r.id} data-tour={i === 0 ? "rule-row" : undefined}>
              <FieldContent>
                <FieldTitle>{r.name}</FieldTitle>
                <When rule={r} sources={sources} categories={categories} />
                {r.action.type === "reject" && <FieldDescription>Sender is told: {r.action.message}</FieldDescription>}
                <div className="flex flex-wrap items-center gap-2">
                  {action.text && <Badge variant={action.bad ? "destructive" : "secondary"}>{action.text}</Badge>}
                  {r.action.type === "label" && r.action.category_ids.flatMap((id) => categories.find((x) => x.id === id) ?? []).map((x) => <CategoryChip key={x.id} category={x} />)}
                  <Badge variant="outline">{r.hit_count.toLocaleString()} matched</Badge>
                </div>
              </FieldContent>
              <Switch checked={r.enabled} onCheckedChange={(enabled) => void run(patch.mutateAsync({ id: r.id, body: { enabled } }))} aria-label={`${r.name} on or off`} />
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`More for ${r.name}`}><RiMoreLine /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-fit">
                  <DropdownMenuItem onSelect={() => setDraft(draftOf(r))}><RiPencilLine />Edit</DropdownMenuItem>
                  {stage !== "relay" && <DropdownMenuItem disabled={i === 0 || order.isPending} onSelect={() => move(i, -1)}><RiArrowUpLine />Move up</DropdownMenuItem>}
                  {stage !== "relay" && <DropdownMenuItem disabled={i === mine.length - 1 || order.isPending} onSelect={() => move(i, 1)}><RiArrowDownLine />Move down</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            </Row>
          );
        })}
        {stage === "drop" && (
          <Row orientation="responsive">
            <About title="What a dropped sender sees">200 keeps bots from learning they were caught.</About>
            <Segmented label="Response to dropped messages" value={inbox.drop_response} onChange={(drop_response) => void run(settings.mutateAsync({ drop_response }))} options={[["accept", "200 OK, silently"], ["forbid", "403 Forbidden"]]} />
          </Row>
        )}
        {stage === "relay" && (
          <Row>
            <About title={usual || "No relay"}>Where a post goes when no rule matches it.</About>
            <Button variant="ghost" onClick={() => onTab("relays")}>Change in Relays</Button>
          </Row>
        )}
      </Panel>

      <div data-tour="rule-presets" className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">Start from</span>
          {presets(inbox, stage).map(([name, conditions, message = ""]) => <Button key={name} variant="outline" size="sm" onClick={() => setDraft(blankRule(stage, { name, conditions, message }))}>{name}</Button>)}
      </div>

      {draft && <RuleDrawer inboxId={inbox.id} initial={draft} targets={targets} sources={sources} categories={categories} onClose={() => setDraft(null)} />}
    </>
  );
}
