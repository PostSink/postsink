import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Ellipsis, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { About, headRow, Panel, phoneSwitch, Row, settingsButton, settingsField } from "@/components/settings-panel";
import { columns, Labelled } from "@/components/inbox/settings-tab";
import { AddRelay } from "@/components/inbox/add-relay";
import { useGuide } from "@/components/tour";
import { providerName, SenderFields, useConnected } from "@/components/inbox/sender-fields";
import type { Target } from "@/components/inbox/targets";
import { inboxToDraft, senderEmail, type Draft } from "@/components/inbox-form";
import { api, fmtTime, MAIL_KEYS, useApiMutation, useEmailChoices, useInstance } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Rule } from "@shared/rules";
import type { Inbox } from "@shared/types";

const MARKS = { email: "@", discord: "D", slack: "S", telegram: "T", ntfy: "n", webhook: "{}" } as const;

export function RelaysTab({ inbox, targets, rules, d, set }: { inbox: Inbox; targets: Target[]; rules: Rule[]; d: Draft; set: (patch: Partial<Draft>) => void }) {
  const [adding, setAdding] = useState(false);
  const emails = targets.filter((t) => t.type === "email").length;
  // With accounts an address also has a switch of its own, for every inbox, under Email destinations. Both have to be on.
  const managed = !!useInstance().data?.instance.email.managed;
  const choices = useEmailChoices(inbox.forward_provider, { enabled: managed }).data;
  const turnedOff = (t: Target) => t.type === "email" && !!choices?.managed && !!choices.choices.find((c) => c.email === t.address)?.off;
  useGuide("relays");
  return (
    <>
      <FromPanel inbox={inbox} d={d} set={set} />
      <Panel data-tour="relay-list">
        <Row className={headRow}>
          <About heading title="Where messages are sent" className="flex-[1_1_20rem]">The relays this category has. Which messages go to which relay is set by relay rules, under Rules.</About>
          <Button className={settingsButton} data-tour="add-relay" onClick={() => setAdding(true)}>Add relay</Button>
        </Row>
        {!targets.length && <Row className="text-muted-foreground">No relays yet. Messages stay in this category.</Row>}
        {targets.map((t, i) => <TargetRow key={t.id} first={i === 0} inbox={inbox} target={t} named={rules.filter((r) => (r.action.type === "route_to" || r.action.type === "suppress") && r.action.target_ids.includes(t.id)).length} off={turnedOff(t)} />)}
      </Panel>
      <p className="text-[13px] text-muted-foreground">Dropped, spam and archived messages are never relayed. A failed relay is retried at once, after 5 minutes and after 30 more.</p>
      {adding && <AddRelay inbox={inbox} emails={emails} destinations={targets.length - emails} onClose={() => setAdding(false)} />}
    </>
  );
}

/** One relay. Everything here saves as it is changed. */
function TargetRow({ inbox, target: t, named, first, off }: { inbox: Inbox; target: Target; named: number; first: boolean; off: boolean }) {
  const [confirm, setConfirm] = useState(false);
  const [tested, setTested] = useState(false);
  /** On a phone, Test and Remove wait behind a "more" button. */
  const [more, setMore] = useState(false);

  const keys = [["inbox", inbox.id], ["rules", inbox.id], ...MAIL_KEYS];
  const address = `/inboxes/${inbox.id}/addresses`;
  const hook = `/inboxes/${inbox.id}/destinations/${t.id}`;
  const patch = useApiMutation((body: Record<string, unknown>) => t.type === "email" ? api(address, { method: "PATCH", body: { address: t.address, ...body } }) : api(hook, { method: "PATCH", body }), keys);
  const clear = useApiMutation(() => t.type === "email" ? api(`/inboxes/${inbox.id}`, { method: "PATCH", body: { forward_rules: [] } }) : api(hook, { method: "PATCH", body: { rules: [] } }), keys);
  const remove = useApiMutation(() => t.type === "email" ? api(address, { method: "DELETE", body: { address: t.address } }) : api(hook, { method: "DELETE" }), keys);
  const test = useApiMutation(() => t.type === "email" ? api(`${address}/test`, { method: "POST", body: { address: t.address } }) : api(`${hook}/test`, { method: "POST" }), keys);
  const run = (fn: Promise<unknown>) => fn.catch((e: Error) => toast.error(e.message));
  const sendTest = () => void run(test.mutateAsync(undefined as never).then(() => { setTested(true); setTimeout(() => setTested(false), 2500); }));

  const d = t.destination;
  const failed = d?.last_status === "failed";
  const status = d
    ? failed ? `Failed${d.last_at ? ` ${fmtTime(d.last_at)}` : ""}${d.last_error ? `: ${d.last_error}` : ""}` : d.last_at ? `Last sent ${fmtTime(d.last_at)}` : d.summary
    : "Email";
  const conditions = d ? d.rules.length : inbox.forward_rules.length;

  return (
    <Row data-tour={first ? "relay-row" : undefined} className="max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:gap-y-3 max-sm:px-4 max-sm:py-4">
      <div className="flex min-w-0 flex-[1_1_15rem] items-center gap-3">
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-muted font-semibold">{MARKS[t.type]}</span>
        <div className="min-w-0">
          <div className="truncate font-semibold">{t.name}</div>
          <div className={cn("text-[13px] break-words text-muted-foreground", failed && "text-destructive")}>{status}{named > 0 ? ` · in ${named} ${named === 1 ? "rule" : "rules"}` : t.mode === "rule_only" && " · no rule sends to it yet"}</div>
          {off && (
            <div className="text-[13px] text-amber-700 dark:text-amber-400">
              Turned off for every inbox, so nothing is sent to it. Turn it on under <Link to="/settings?tab=destinations" className="font-medium underline underline-offset-2">Email destinations</Link>.
            </div>
          )}
          {conditions > 0 && (
            <div className="text-[13px] text-muted-foreground">
              Also limited by {conditions} {conditions === 1 ? "condition" : "conditions"} set through the app or API.{" "}
              <button type="button" className="cursor-pointer font-medium text-primary underline-offset-2 hover:underline" onClick={() => void run(clear.mutateAsync(undefined as never))}>{t.type === "email" ? "Remove from all email" : "Remove"}</button>
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 max-sm:contents">
        <div className="flex items-center gap-2 max-sm:contents">
          <Button variant="ghost" className={cn(settingsButton, "px-3 text-muted-foreground max-sm:hidden")} disabled={test.isPending} onClick={sendTest}>
            {test.isPending && <Loader2 className="animate-spin" />}{tested ? "Sent" : "Test"}
          </Button>
          <Switch className={cn(phoneSwitch, "max-sm:col-start-2 max-sm:row-start-1 max-sm:self-start max-sm:justify-self-end")} checked={t.enabled} disabled={patch.isPending} onCheckedChange={(enabled) => void run(patch.mutateAsync({ enabled }))} aria-label={`${t.name} on or off`} />
          <Button variant="ghost" size="icon" className="size-11 text-muted-foreground max-sm:hidden" aria-label={`Remove ${t.name}`} onClick={() => setConfirm(true)}><X /></Button>
        </div>
        <Button variant="outline" size="icon" className="col-start-2 row-start-2 size-11 rounded-[10px] sm:hidden" aria-label={`More for ${t.name}`} aria-expanded={more} onClick={() => setMore(!more)}><Ellipsis /></Button>
        {more && (
          <div className="col-span-2 grid grid-cols-2 gap-2 sm:hidden">
            <Button variant="outline" className={settingsButton} disabled={test.isPending} onClick={sendTest}>{test.isPending && <Loader2 className="animate-spin" />}{tested ? "Test sent" : "Send a test"}</Button>
            <Button variant="outline" className={cn(settingsButton, "text-destructive hover:text-destructive")} aria-label={`Remove ${t.name}`} onClick={() => setConfirm(true)}>Remove</Button>
          </div>
        )}
      </div>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Remove {t.name}?</AlertDialogTitle><AlertDialogDescription>Messages stop being sent there{named > 0 ? ", and it is taken out of the rules that name it. A rule left with no relay is switched off" : ""}.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => void run(remove.mutateAsync(undefined as never))}>Remove</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Row>
  );
}

/**
 * Where email relays come from, and what their subject says. Self-hosted, the sender is chosen here; with accounts email
 * goes out from the service's own address, so only the subject is the owner's to set. A plan without email has neither.
 */
function FromPanel({ inbox, d, set }: { inbox: Inbox; d: Draft; set: (patch: Partial<Draft>) => void }) {
  const instance = useInstance().data?.instance;
  if (instance?.refused?.email) return null;
  return (
    <Panel data-tour="relay-from">
      {instance?.email.managed
        ? (
          <Row>
            <About heading title="From" className="flex-[1_1_16rem]">Email relays are sent from this address, to verified addresses only.</About>
            {instance.email.from && <Input readOnly aria-label="Email is sent from" className={cn(settingsField, "max-sm:w-full sm:w-[320px]")} value={instance.email.from} />}
          </Row>
        )
        : <SenderRows inbox={inbox} />}
      <Row className={columns}>
        <Labelled label="Subject" help={<>The subject of relayed email. <code>{"{{name}}"}</code> inserts that field.</>}><Input className={settingsField} value={d.subject_template} onChange={(e) => set({ subject_template: e.target.value })} /></Labelled>
      </Row>
    </Panel>
  );
}

/** The one sender every email relay of this inbox is sent from. */
function SenderRows({ inbox }: { inbox: Inbox }) {
  const [params] = useSearchParams();
  const back = params.get("provider"); // set when coming back from connecting a provider
  const chosen = back === "cloudflare" || back === "resend" ? back : null;
  const [edit, setEdit] = useState<Draft | null>(() => (chosen ? { ...inboxToDraft(inbox), forward_provider: chosen } : null));
  const connected = useConnected(inbox.forward_provider);
  const save = useApiMutation((body: unknown) => api(`/inboxes/${inbox.id}`, { method: "PATCH", body }), [["inbox", inbox.id], ...MAIL_KEYS]);

  const done = async () => {
    if (!edit) return;
    const next = { forward_provider: edit.forward_provider, sender_email: senderEmail(edit) };
    if (next.forward_provider !== inbox.forward_provider || (next.sender_email && next.sender_email !== inbox.sender_email)) {
      try { await save.mutateAsync(next); toast.success("Sender saved"); } catch (e) { return void toast.error((e as Error).message); }
    }
    setEdit(null);
  };

  return (
    <>
      <Row>
        <About heading title="From" className="flex-[1_1_20rem]">
          {inbox.sender_email
            ? <>Sent with {providerName(inbox.forward_provider)} from <b className="break-all text-foreground">{inbox.sender_email}</b>. Used by every email relay.{!connected && ` ${providerName(inbox.forward_provider)} isn’t connected.`}</>
            : "Choose the domain and name email relays are sent from. Only a domain that has had a test delivered can be chosen."}
        </About>
        <Button variant="outline" className={settingsButton} aria-expanded={!!edit} disabled={save.isPending} onClick={() => (edit ? void done() : setEdit(inboxToDraft(inbox)))}>
          {save.isPending && <Loader2 className="animate-spin" />}{edit ? "Done" : inbox.sender_email ? "Change" : "Choose"}
        </Button>
      </Row>
      {edit && <Row className="block"><SenderFields d={edit} set={(p) => setEdit((x) => ({ ...x!, ...p }))} /></Row>}
    </>
  );
}
