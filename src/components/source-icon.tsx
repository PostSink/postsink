import { CreditCard, GitBranch, Globe, Inbox, KeyRound, Link2, Webhook, type LucideIcon } from "lucide-react";
import type { SourceType } from "@shared/sources";

const ICONS: Record<SourceType, LucideIcon> = { website: Globe, github: GitBranch, stripe: CreditCard, standard: Webhook, hmac_sha256: Webhook, key: KeyRound, url: Link2 };

/** What a post came from, at a glance. Posts from before there were sources have the plain one. */
export function SourceIcon({ type, className }: { type?: SourceType | null; className?: string }) {
  const Icon = type ? ICONS[type] : Inbox;
  return <Icon aria-hidden className={className} />;
}
