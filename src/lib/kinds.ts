import { Globe, Inbox as InboxIcon, Webhook, type LucideIcon } from "lucide-react";
import { DEFAULT_FILTERS, type InboxKind } from "@shared/types";
import type { Draft } from "@/components/inbox-form";

export const KINDS: { value: InboxKind; title: string; text: string; icon: LucideIcon }[] = [
  { value: "form", title: "Website form", text: "A contact or support form on your site. Shows who wrote, with Reply.", icon: Globe },
  { value: "webhook", title: "Webhook", text: "Reports and alerts from automations and CI. Shows what happened.", icon: Webhook },
  { value: "generic", title: "General", text: "Anything else that can POST. Plain list, no assumptions.", icon: InboxIcon },
];

export const kindMeta = (k: InboxKind | undefined) => KINDS.find((x) => x.value === k) ?? KINDS[2];

/**
 * Sensible starting settings for a new inbox of this kind. Applied once, when the inbox is created: changing the kind of an
 * existing inbox only changes how it's shown and never touches its rules or other settings. `filters` become the inbox's
 * first check and spam rules.
 */
export function kindPreset(kind: InboxKind): Partial<Draft> {
  switch (kind) {
    case "form":
      return { kind, mode: "browser", rate_limit_max: "5", daily_limit: "200", honeypot_field: "website", reply_to_field: "email", filters: { ...DEFAULT_FILTERS, requiredFields: ["email", "message"] } };
    case "webhook":
      return { kind, mode: "server", rate_limit_max: "60", daily_limit: "0", honeypot_field: "", reply_to_field: "", filters: { ...DEFAULT_FILTERS, requiredFields: [], maxLinks: null, maxFieldLength: 2 * 1024 * 1024 } };
    default:
      return { kind, mode: "server", rate_limit_max: "60", daily_limit: "0", honeypot_field: "", reply_to_field: "email", filters: { ...DEFAULT_FILTERS, requiredFields: [] } };
  }
}
