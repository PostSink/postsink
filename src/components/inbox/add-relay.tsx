import { useState } from "react";
import { Link } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { choiceTile, settingsButton, settingsField } from "@/components/settings-panel";
import { ConfigureProvider } from "@/components/configure-provider";
import { Drawer, drawerActions } from "@/components/inbox/drawer";
import { SenderFields } from "@/components/inbox/sender-fields";
import { useGuide } from "@/components/tour";
import { inboxToDraft, senderEmail } from "@/components/inbox-form";
import { api, ApiError, MAIL_KEYS, useApiMutation, useEmailChoices, useInstance } from "@/lib/api";
import { useUiExtension } from "@/lib/extension";
import { cn } from "@/lib/utils";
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

  const keys = [["inbox", inbox.id], ["destinations"], ...MAIL_KEYS];
  const create = useApiMutation(() => type === "email"
    ? api(`/inboxes/${inbox.id}/addresses`, { method: "POST", body: { address: cfg.address, mode: "rule_only", ...(inbox.sender_email || managed ? {} : { sender_email: senderEmail(sender), forward_provider: sender.forward_provider }) } })
    : api(`/inboxes/${inbox.id}/destinations`, { method: "POST", body: { type, name, mode: "rule_only", config: cfg } }), keys);
  // Only an address that has had a test delivered with the sender's provider can be chosen (with accounts: a verified one).
  const provider = inbox.sender_email ? inbox.forward_provider : sender.forward_provider;
  const { data: known } = useEmailChoices(provider);
  const choices = known?.choices ?? [];

  const set = (k: string, v: string) => { setCfg((c) => ({ ...c, [k]: v })); setProblem(null); };
  const full = type === "email" ? emails >= 10 : destinations >= 5;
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

  const text = (key: string, label: string, props: React.ComponentProps<typeof Input> = {}, help?: React.ReactNode, after?: React.ReactNode) => (
    <label className="flex flex-col gap-1.5 font-medium">{label}
      <span className="flex gap-2">
        <Input className={settingsField} autoComplete="off" spellCheck={false} value={cfg[key] ?? ""} onChange={(e) => set(key, e.target.value)} aria-invalid={problem?.field === key} {...props} />
        {after}
      </span>
      {problem?.field === key ? <span className="text-[13px] font-normal text-destructive">{problem.message}</span> : help && <span className="text-[13px] font-normal text-muted-foreground">{help}</span>}
    </label>
  );
  const shown = problem && !["url", "token", "chat_id", "topic", "server", "secret", "address"].includes(problem.field ?? "") ? problem : null;
  const why = TYPES.map(([id]) => refusedFor(id)).find(Boolean);

  return (
    <Drawer open onClose={onClose} title="Add a relay"
      footer={<div className={cn(drawerActions, "ml-auto")}>
        <Button variant="outline" className={settingsButton} onClick={onClose}>Cancel</Button>
        <Button type="submit" form="add-relay" data-tour="relay-submit" className={settingsButton} disabled={!filled || full || create.isPending}>{create.isPending && <Loader2 className="animate-spin" />}Add relay</Button>
      </div>}>
      <form id="add-relay" onSubmit={submit} className="flex flex-col gap-6">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3" role="group" aria-label="Type" data-tour="relay-types">
          {TYPES.map(([id, title, hint]) => {
            const off = !!refusedFor(id);
            return (
              <button key={id} type="button" aria-pressed={type === id} disabled={off} onClick={() => { setType(id); setCfg({}); setName(""); setProblem(null); }} className={cn(choiceTile(type === id), "px-3.5 py-3 disabled:cursor-default disabled:opacity-45")}>
                <span className="block font-semibold">{title}</span><span className="text-[13px] text-muted-foreground">{off ? note : hint}</span>
              </button>
            );
          })}
        </div>
        {why && <p className="-mt-3 text-[13px] text-muted-foreground">{why}</p>}

        {type === "email" && (
          <div className="flex flex-col gap-2">
            <span className="font-medium">Send to</span>
            {choices.length > 0 ? (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Send to">
                {choices.map((c) => (
                  <button key={c.email} type="button" aria-pressed={cfg.address === c.email} disabled={!c.usable || inbox.forward_to.includes(c.email)} onClick={() => set("address", c.email)} className={cn(choiceTile(cfg.address === c.email), "px-3.5 py-2.5 text-left break-all disabled:cursor-default disabled:opacity-45")}>
                    {c.email}{!c.usable && <span className="block text-[13px] text-muted-foreground">{c.note}</span>}
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-[13px] text-muted-foreground">{managed ? "No address is verified yet." : "No address has had a test delivered yet."}</p>
            )}
            <span className="text-[13px] text-muted-foreground">{managed ? "Only verified addresses are listed." : "Only addresses that have had a test email delivered are listed."} <Link className="underline underline-offset-2" to="/settings?tab=destinations">{managed ? "Add or verify one in Account settings" : "Add or test one in Account settings"}</Link>.</span>
          </div>
        )}
        {(type === "discord" || type === "slack") && text("url", type === "discord" ? "Webhook URL" : "Incoming webhook URL",
          { type: "password", placeholder: type === "discord" ? "https://discord.com/api/webhooks/…" : "https://hooks.slack.com/services/…" }, "Stored encrypted and never shown again.")}
        {type === "webhook" && <>
          {text("url", "Endpoint URL", { placeholder: "https://api.example.com/hooks" }, "Each message is posted as it arrived, never with your keys or cookies. Stored encrypted.")}
          {text("secret", "Signing secret (optional)", { type: "password" }, <>Adds <code>X-PostSink-Signature-V2</code>, a timestamped HMAC-SHA256 of the body.</>)}
        </>}
        {type === "telegram" && <>
          {text("token", "Bot token", { type: "password", placeholder: "123456789:AA…" }, "Create a bot with @BotFather and paste its token. Stored encrypted.")}
          {text("chat_id", "Chat ID", { placeholder: "-1001234567890 or @mychannel" }, "Add the bot to the chat first, then send it a message so it can reply there.")}
        </>}
        {type === "ntfy" && <>
          {text("topic", "Topic", { placeholder: "a long, hard-to-guess name" }, "Anyone who knows the topic can read it.",
            <Button type="button" variant="outline" className={settingsButton} onClick={() => set("topic", newTopic())}>Generate</Button>)}
          {text("server", "Server (optional)", { placeholder: "https://ntfy.sh" }, "Leave empty for ntfy.sh.")}
          {text("token", "Access token (optional)", { type: "password", placeholder: "tk_…" })}
        </>}
        {type !== "email" && (
          <label className="flex flex-col gap-1.5 font-medium">Name (optional)
            <Input className={settingsField} value={name} onChange={(e) => setName(e.target.value)} placeholder={TYPES.find((t) => t[0] === type)![1]} />
          </label>
        )}

        {type === "email" && !inbox.sender_email && !managed && (
          <div className="flex flex-col gap-2.5">
            <h3 className="font-semibold">Sent from</h3>
            <SenderFields d={sender} set={(p) => { setSender((s) => ({ ...s, ...p })); setProblem(null); }} />
          </div>
        )}

        <p className="text-[13px] text-muted-foreground" data-tour="relay-rule-note">A new relay receives nothing until a relay rule sends messages to it. Add one under <Link className="underline underline-offset-2" to={`?tab=rules`} onClick={onClose}>Rules</Link>.</p>

        {full && <p className="text-[13px] text-muted-foreground">{type === "email" ? "10 addresses is the most per category." : "5 chat, push and webhook relays is the most per category."}</p>}
        {shown && <p className="text-[13px] text-destructive" role="alert">{shown.message}</p>}
        {(problem?.code === "forwarding_needs_cloudflare" || problem?.code === "forwarding_needs_resend") && <ConfigureProvider provider={problem.code === "forwarding_needs_resend" ? "resend" : "cloudflare"} />}
        {(problem?.code === "sender_untested" || problem?.code === "recipient_untested") && <Button asChild variant="outline" className={cn(settingsButton, "self-start")}><Link to="/settings?tab=providers">Open Account settings to send a test</Link></Button>}
        {problem?.code === "recipient_unverified" && <Button asChild variant="outline" className={cn(settingsButton, "self-start")}><Link to="/settings?tab=destinations">Open Account settings to verify it</Link></Button>}
      </form>
    </Drawer>
  );
}
