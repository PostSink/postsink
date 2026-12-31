import { Link, useLocation } from "react-router-dom";
import { RiCloudLine, RiSendPlaneLine } from "@remixicon/react";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Button } from "@/components/ui/button";
import { useInstance } from "@/lib/api";
import { providerSetupLink } from "@/lib/nav";

const COPY = {
  cloudflare: { name: "Cloudflare Worker", icon: RiCloudLine, note: "Add a domain that is onboarded for Email Sending in your Cloudflare account." },
  resend: { name: "Resend", icon: RiSendPlaneLine, note: "Requires a Resend API key and a domain verified in Resend." },
} as const;

/**
 * Shown wherever something needs a provider that isn't connected yet. The button goes to Account settings and remembers
 * this page, so once the connection works you land right back here.
 */
export function ConfigureProvider({ provider }: { provider: "cloudflare" | "resend" }) {
  const { pathname, search } = useLocation();
  const { data } = useInstance();
  const c = COPY[provider];
  // Come back with the same provider chosen, or the page would forget what you picked while you were away.
  const back = new URLSearchParams(search);
  back.set("provider", provider);
  const returnTo = `${pathname}?${back.toString()}`;
  const reconnect = provider === "resend" && !!data?.instance.resend.unreadable;
  return (
    <Item variant="outline">
      <ItemMedia variant="icon"><c.icon /></ItemMedia>
      <ItemContent><ItemTitle>{reconnect ? `Reconnect ${c.name}` : `Set up ${c.name}`}</ItemTitle><ItemDescription>{reconnect ? "The saved credentials can't be read any more." : c.note}</ItemDescription></ItemContent>
      <ItemActions><Button asChild size="sm"><Link to={providerSetupLink(returnTo)}>Set up {c.name}</Link></Button></ItemActions>
    </Item>
  );
}
