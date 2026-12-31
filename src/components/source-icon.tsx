import { RiBankCardLine, RiGitBranchLine, RiGlobalLine, RiInboxLine, RiKeyLine, RiLinkM, RiWebhookLine, type RemixiconComponentType } from "@remixicon/react";
import type { SourceType } from "@shared/sources";

const ICONS: Record<SourceType, RemixiconComponentType> = { website: RiGlobalLine, github: RiGitBranchLine, stripe: RiBankCardLine, standard: RiWebhookLine, hmac_sha256: RiWebhookLine, key: RiKeyLine, url: RiLinkM };

/** What a post came from, at a glance. Posts from before there were sources have the plain one. */
export function SourceIcon({ type, className }: { type?: SourceType | null; className?: string }) {
  const Icon = type ? ICONS[type] : RiInboxLine;
  return <Icon aria-hidden className={className} />;
}
