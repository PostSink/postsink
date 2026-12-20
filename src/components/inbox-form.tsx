import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Globe, KeyRound, Loader2 } from "lucide-react";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDomains } from "@/lib/api";
import { DEFAULT_FILTERS, type Filters, type ForwardProvider, type Inbox, type InboxKind, type InboxMode, type MatchMode, type MatchRule } from "@shared/types";
import { cn } from "@/lib/utils";

export interface Draft {
  name: string; description: string; mode: InboxMode;
  /** What the inbox is for. Only changes how it is shown. */
  kind: InboxKind;
  /** Optional email forwarding. The addresses are kept while it's off. */
  forward_enabled: boolean; forward_provider: ForwardProvider; forward_to: string[]; forward_rules: MatchRule[]; forward_match: MatchMode;
  sender_local: string; sender_domain: string; sender_name: string;
  subject_template: string; reply_to_field: string;
  allowed_origins: string[]; honeypot_field: string; turnstile_secret: string;
  filters: Filters;
  rate_limit_max: string; rate_limit_window: string; daily_limit: string; retention_days: string;
}

export const emptyDraft = (): Draft => ({
  name: "", description: "", mode: "browser", kind: "form",
  forward_enabled: false, forward_provider: "cloudflare", forward_to: [], forward_rules: [], forward_match: "all",
  sender_local: "contact", sender_domain: "", sender_name: "",
  subject_template: "[{{inbox}}] New message from {{name}}", reply_to_field: "email",
  allowed_origins: [], honeypot_field: "website", turnstile_secret: "",
  filters: { ...DEFAULT_FILTERS, requiredFields: ["email", "message"] },
  rate_limit_max: "5", rate_limit_window: "60", daily_limit: "200", retention_days: "",
});

export function inboxToDraft(m: Inbox): Draft {
  const [local, ...rest] = m.sender_email.split("@");
  return {
    name: m.name, description: m.description, mode: m.mode, kind: m.kind,
    forward_enabled: m.forward_enabled, forward_provider: m.forward_provider, forward_to: m.forward_to, forward_rules: m.forward_rules, forward_match: m.forward_match,
    sender_local: local || "contact", sender_domain: rest.join("@"), sender_name: m.sender_name,
    subject_template: m.subject_template, reply_to_field: m.reply_to_field,
    allowed_origins: m.allowed_origins, honeypot_field: m.honeypot_field, turnstile_secret: m.turnstile_secret,
    filters: m.filters, rate_limit_max: String(m.rate_limit_max), rate_limit_window: String(m.rate_limit_window),
    daily_limit: String(m.daily_limit), retention_days: m.retention_days === null ? "" : String(m.retention_days),
  };
}

/** "" until a domain is chosen, so an inbox that never forwards has no sender at all. */
export const senderEmail = (d: Draft) => (d.sender_domain.trim() ? `${d.sender_local.trim().toLowerCase()}@${d.sender_domain.trim().toLowerCase()}` : "");

export function draftToBody(d: Draft) {
  return {
    name: d.name.trim(), description: d.description.trim(), mode: d.mode, kind: d.kind,
    forward_enabled: d.forward_enabled, forward_provider: d.forward_provider, forward_to: d.forward_to, forward_rules: d.forward_rules.filter((r) => r.field.trim()), forward_match: d.forward_match,
    sender_email: senderEmail(d), sender_name: d.sender_name.trim(),
    subject_template: d.subject_template, reply_to_field: d.reply_to_field.trim(),
    allowed_origins: d.mode === "browser" ? d.allowed_origins : [],
    honeypot_field: d.mode === "browser" ? d.honeypot_field.trim() : "",
    turnstile_secret: d.mode === "browser" ? d.turnstile_secret : "",
    filters: d.filters,
    rate_limit_max: Number(d.rate_limit_max), rate_limit_window: Number(d.rate_limit_window), daily_limit: Number(d.daily_limit),
    retention_days: d.retention_days.trim() === "" ? null : Number(d.retention_days),
  };
}


type SectionProps = { d: Draft; set: (patch: Partial<Draft>) => void };

// ---- sections -----------------------------------------------------------------------------

export function ModeField({ d, set }: SectionProps) {
  return (
      <Field>
        <FieldLabel>Where will messages come from?</FieldLabel>
        <RadioGroup value={d.mode} onValueChange={(v) => set({
          mode: v as InboxMode, rate_limit_max: v === "server" ? "60" : "5", daily_limit: v === "server" ? "0" : "200",
          // A form needs to be filled in properly; a webhook sends whatever shape it has.
          filters: { ...d.filters, requiredFields: v === "server" ? [] : ["email", "message"] },
        })} className="grid gap-3 sm:grid-cols-2">
          {([
            ["browser", Globe, "A form on my website", "Visitors fill it in on your site"],
            ["server", KeyRound, "A webhook or server", "Posts JSON with a secret key"],
          ] as const).map(([v, Icon, title, text]) => (
            <label key={v} htmlFor={`mode-${v}`} className={cn("flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors", d.mode === v ? "border-primary bg-primary/5" : "hover:bg-muted/50")}>
              <RadioGroupItem value={v} id={`mode-${v}`} className="mt-1" />
              <div className="space-y-1"><div className="flex items-center gap-1.5 text-sm font-medium"><Icon className="size-4" />{title}</div><p className="text-xs text-muted-foreground">{text}</p></div>
            </label>
          ))}
        </RadioGroup>
      </Field>
  );
}

/** Where copies come from: a domain that has had a test delivered with the chosen provider, and the name before the @. */
export function SenderSection({ d, set }: SectionProps) {
  const { data, isLoading } = useDomains();
  const ready = data?.domains.filter((x) => x.provider === d.forward_provider && x.test.status === "tested").map((x) => x.name) ?? [];

  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="sender-domain">Send copies from</FieldLabel>
        {isLoading ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading your domains…</div> : ready.length === 0 ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
            No domain has been tested with {d.forward_provider === "resend" ? "Resend" : "Cloudflare"} yet.
            <Button asChild size="sm" variant="outline"><Link to="/settings?tab=providers">Test a domain in Account settings</Link></Button>
          </p>
        ) : (
          <Select value={d.sender_domain} onValueChange={(v) => set({ sender_domain: v })}>
            <SelectTrigger id="sender-domain"><SelectValue placeholder="Choose a domain" /></SelectTrigger>
            <SelectContent><SelectGroup><SelectLabel>Tested</SelectLabel>{ready.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
        )}
      </Field>
      <Field>
        <FieldLabel htmlFor="sender-local">Sender address</FieldLabel>
        <InputGroup>
          <InputGroupInput id="sender-local" value={d.sender_local} onChange={(e) => set({ sender_local: e.target.value.replace(/[^A-Za-z0-9._+-]/g, "") })} />
          <InputGroupAddon align="inline-end"><InputGroupText>@{d.sender_domain || "your-domain"}</InputGroupText></InputGroupAddon>
        </InputGroup>
        <FieldDescription>Copies come from <b>{senderEmail(d) || `${d.sender_local || "contact"}@your-domain`}</b>. Replying goes to the visitor.</FieldDescription>
      </Field>
    </FieldGroup>
  );
}
