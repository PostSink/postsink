import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Loader2 } from "lucide-react";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDomains } from "@/lib/api";
import { type Filters, type ForwardProvider, type Inbox, type InboxKind, type InboxMode, type MatchMode, type MatchRule } from "@shared/types";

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

type SectionProps = { d: Draft; set: (patch: Partial<Draft>) => void };

// ---- sections -----------------------------------------------------------------------------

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
