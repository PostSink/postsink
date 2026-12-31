import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Choices, Labelled } from "@/components/settings-panel";
import { ConfigureProvider } from "@/components/configure-provider";
import { Drawer } from "@/components/inbox/drawer";
import { SenderFields } from "@/components/inbox/sender-fields";
import { useGuide } from "@/components/tour";
import { inboxToDraft, senderEmail } from "@/components/inbox-form";
import { api, ApiError, MAIL_KEYS, useApiMutation, useEmailChoices, useInstance } from "@/lib/api";
import { useUiExtension } from "@/lib/extension";
import type { DestinationType, Inbox } from "@shared/types";

type Type = "email" | DestinationType;
const TYPES: [Type, string, string][] = [
  ["email", "Email", "An address"], ["discord", "Discord", "Channel webhook"], ["slack", "Slack", "Incoming webhook"],
  ["telegram", "Telegram", "Bot and chat"], ["ntfy", "ntfy", "Phone push"], ["webhook", "Webhook", "Any HTTPS URL"],
];

/** An ntfy.sh topic is public: anyone who knows the name can read it, so the name is the password. */
const newTopic = () => "postsink-" + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => "abcdefghijklmnopqrstuvwxyz234567"[b % 32]).join("");

type Problem = { field?: string; code?: string; message: string };

export function AddRelay({ inbox, emails, destinations, onClose }: { inbox: Inbox; emails: number; destinations: number; onClose: () => void }) {
  const instance = useInstance().data?.instance;
  const refused = instance?.refused ?? {};
  const managed = !!instance?.email.managed;
  const note = useUiExtension()?.paidNote ?? "Not on your plan";
  // What the plan leaves out (with accounts) is disabled, and the first thing it allows is chosen to begin with.
  const refusedFor = (id: Type) => (id === "email" ? refused.email : refused[`relay:${id}`]);
  const [picked, setType] = useState<Type | null>(null);
  const type: Type = picked ?? TYPES.find(([id]) => !refusedFor(id))?.[0] ?? "email";
  const [cfg, setCfg] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [sender, setSender] = useState(() => inboxToDraft(inbox));
  const [problem, setProblem] = useState<Problem | null>(null);
  useGuide("add-relay");

  const keys = [["destinations"], ...MAIL_KEYS];
  const create = useApiMutation(() => type === "email"
    ? api(`/inboxes/${inbox.id}/addresses`, { method: "POST", body: { address: cfg.address, mode: "rule_only", ...(inbox.sender_email || managed ? {} : { sender_email: senderEmail(sender), forward_provider: sender.forward_provider }) } })
    : api(`/inboxes/${inbox.id}/destinations`, { method: "POST", body: { type, name, mode: "rule_only", config: cfg } }), keys);
  // Only an address that has had a test delivered with the sender's provider can be chosen (with accounts: a verified one).
  const provider = inbox.sender_email ? inbox.forward_provider : sender.forward_provider;
  const { data: known } = useEmailChoices(provider);
  const choices = known?.choices ?? [];

  const set = (k: string, v: string) => { setCfg((c) => ({ ...c, [k]: v })); setProblem(null); };
  const full = type === "email" ? emails >= 10 : destinations >= 20;
  const filled = type === "email" ? !!cfg.address?.trim() && (managed || !!inbox.sender_email || !!senderEmail(sender))
    : type === "telegram" ? !!cfg.token && !!cfg.chat_id : type === "ntfy" ? !!cfg.topic : !!cfg.url;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await create.mutateAsync(undefined as never);
      toast.success("Relay added");
      onClose();
    } catch (err) {
      setProblem({ message: (err as Error).message, ...(err instanceof ApiError ? { field: err.field, code: err.code } : {}) });
    }
  };

  const text = (key: string, label: string, props: React.ComponentProps<typeof InputGroupInput> = {}, help?: React.ReactNode, after?: React.ReactNode) => (
    <Field data-invalid={problem?.field === key || undefined}>
      <FieldLabel htmlFor={`relay-${key}`}>{label}</FieldLabel>
      <InputGroup>
        <InputGroupInput id={`relay-${key}`} autoComplete="off" spellCheck={false} value={cfg[key] ?? ""} onChange={(e) => set(key, e.target.value)} aria-invalid={problem?.field === key} {...props} />
        {after && <InputGroupAddon align="inline-end">{after}</InputGroupAddon>}
      </InputGroup>
      {problem?.field === key ? <FieldError>{problem.message}</FieldError> : help && <FieldDescription>{help}</FieldDescription>}
    </Field>
  );
  const shown = problem && !["url", "token", "chat_id", "topic", "server", "secret", "address"].includes(problem.field ?? "") ? problem : null;
  const why = TYPES.map(([id]) => refusedFor(id)).find(Boolean);

  return (
    <Drawer open onClose={onClose} title="Add a relay"
      footer={<>
        <Button type="submit" form="add-relay" data-tour="relay-submit" disabled={!filled || full || create.isPending}>{create.isPending && <Spinner />}Add relay</Button>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
      </>}>
      <form id="add-relay" onSubmit={submit}><FieldGroup>
        <Choices label="Type" data-tour="relay-types" value={type} onChange={(id) => { setType(id); setCfg({}); setName(""); setProblem(null); }} options={TYPES.map(([id, title, hint]) => ({ value: id, title, text: refusedFor(id) ? note : hint, disabled: !!refusedFor(id) }))} />
        {why && <FieldDescription>{why}</FieldDescription>}

        {type === "email" && (
          <FieldSet>
            <FieldLegend variant="label">Send to</FieldLegend>
            {choices.length > 0
              ? <Choices label="Send to" value={cfg.address ?? ""} onChange={(v) => set("address", v)} options={choices.map((c) => ({ value: c.email, title: c.email, text: c.usable ? undefined : c.note, disabled: !c.usable || inbox.forward_to.includes(c.email) }))} />
              : <FieldDescription>{managed ? "No address is verified yet." : "No address has had a test delivered yet."}</FieldDescription>}
            <FieldDescription>{managed ? "Only verified addresses are listed." : "Only addresses that have had a test email delivered are listed."} <Link to="/settings?tab=destinations">{managed ? "Add or verify one in Account settings" : "Add or test one in Account settings"}</Link>.</FieldDescription>
          </FieldSet>
        )}
        {(type === "discord" || type === "slack") && text("url", type === "discord" ? "Webhook URL" : "Incoming webhook URL",
          { type: "password", placeholder: type === "discord" ? "https://discord.com/api/webhooks/…" : "https://hooks.slack.com/services/…" }, "Stored encrypted and never shown again.")}
        {type === "webhook" && <>
          {text("url", "Endpoint URL", { placeholder: "https://api.example.com/hooks" }, "Each post is sent on as it arrived, never with your keys or cookies. Stored encrypted.")}
          {text("secret", "Signing secret (optional)", { type: "password" }, <>Adds <code>X-PostSink-Signature-V2</code>, a timestamped HMAC-SHA256 of the body.</>)}
        </>}
        {type === "telegram" && <>
          {text("token", "Bot token", { type: "password", placeholder: "123456789:AA…" }, "Create a bot with @BotFather and paste its token. Stored encrypted.")}
          {text("chat_id", "Chat ID", { placeholder: "-1001234567890 or @mychannel" }, "Add the bot to the chat first, then send it a message so it can reply there.")}
        </>}
        {type === "ntfy" && <>
          {text("topic", "Topic", { placeholder: "a long, hard-to-guess name" }, "Anyone who knows the topic can read it.",
            <InputGroupButton onClick={() => set("topic", newTopic())}>Generate</InputGroupButton>)}
          {text("server", "Server (optional)", { placeholder: "https://ntfy.sh" }, "Leave empty for ntfy.sh.")}
          {text("token", "Access token (optional)", { type: "password", placeholder: "tk_…" })}
        </>}
        {type !== "email" && (
          <Labelled label="Name (optional)"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={TYPES.find((t) => t[0] === type)![1]} /></Labelled>
        )}

        {type === "email" && !inbox.sender_email && !managed && (
          <FieldSet>
            <FieldLegend variant="label">Sent from</FieldLegend>
            <SenderFields d={sender} set={(p) => { setSender((s) => ({ ...s, ...p })); setProblem(null); }} />
          </FieldSet>
        )}

        <FieldDescription data-tour="relay-rule-note">A new relay receives nothing until a relay rule sends posts to it. Add one under <Link to={`?tab=rules`} onClick={onClose}>Rules</Link>.</FieldDescription>

        {full && <FieldDescription>{type === "email" ? "10 addresses is the most." : "20 chat, push and webhook relays is the most."}</FieldDescription>}
        {shown && <FieldError>{shown.message}</FieldError>}
        {(problem?.code === "forwarding_needs_cloudflare" || problem?.code === "forwarding_needs_resend") && <ConfigureProvider provider={problem.code === "forwarding_needs_resend" ? "resend" : "cloudflare"} />}
        {(problem?.code === "sender_untested" || problem?.code === "recipient_untested") && <Button asChild variant="outline"><Link to="/settings?tab=providers">Open Account settings to send a test</Link></Button>}
        {problem?.code === "recipient_unverified" && <Button asChild variant="outline"><Link to="/settings?tab=destinations">Open Account settings to verify it</Link></Button>}
      </FieldGroup></form>
    </Drawer>
  );
}
