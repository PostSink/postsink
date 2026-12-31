import { RiBankCardLine, RiGitBranchLine, RiGlobalLine, RiInboxLine, RiKeyLine, RiLinkM, RiWebhookLine, type RemixiconComponentType } from "@remixicon/react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { siteOf, type Source, type SourceType } from "@shared/sources";

const ICONS: Record<SourceType, RemixiconComponentType> = { website: RiGlobalLine, github: RiGitBranchLine, stripe: RiBankCardLine, standard: RiWebhookLine, hmac_sha256: RiWebhookLine, key: RiKeyLine, url: RiLinkM };

/** What a post came from, at a glance. Posts from before there were sources have the plain one. */
export function SourceIcon({ type, className }: { type?: SourceType | null; className?: string }) {
  const Icon = type ? ICONS[type] : RiInboxLine;
  return <Icon aria-hidden className={className} />;
}

/** Who a post is from, as a mail client shows its sender: the icon of the site the source is, or else of its kind of source. */
export function SourceAvatar({ source, type }: { source?: Source; type?: SourceType | null }) {
  const site = source && siteOf(source);
  return (
    <Avatar title={source?.name}>
      {site && <AvatarImage src={`/api/admin/sources/${source.id}/icon?site=${site}`} alt="" />}
      <AvatarFallback><SourceIcon type={type} className="size-4" /></AvatarFallback>
    </Avatar>
  );
}
