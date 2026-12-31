// The avatar at the top right and its menu, as in shadcn's nav-user block: who is signed in and on what plan, then Account
// settings, Notifications, the theme, Take the tour, Help and support, and Sign out.

import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { RiBankCardLine, RiCompassLine, RiComputerLine, RiLogoutBoxRLine, RiMoonLine, RiNotificationLine, RiQuestionLine, RiSettingsLine, RiSunLine } from "@remixicon/react";
import { useTheme } from "next-themes";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
  DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTour } from "@/components/tour";
import { notificationState, useNotifications } from "@/components/device-controls";
import { api, useBox, useSession } from "@/lib/api";
import { useSignOut } from "@/lib/session";
import type { InstanceInfo } from "@shared/types";

export const SUPPORT_URL = "https://postsink.com/support";

const capital = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
const num = (n: number) => n.toLocaleString("en-US");

/** Who is signed in, in words. */
function useWho() {
  const { data: session } = useSession();
  // With accounts, the plan. Asked without Cloudflare lookups, which are slow and not needed.
  const instance = useQuery<{ instance: InstanceInfo }>({ queryKey: ["instance", "local"], queryFn: () => api("/instance?local=1"), enabled: session?.mode === "accounts" });
  const who = session?.email ?? (session?.mode === "access" ? "Cloudflare Access" : "Owner");
  const sub = session?.mode === "accounts" ? "PostSink Cloud" : `${window.location.host} · v${session?.version ?? ""}`;
  const canSignOut = session?.mode === "password" || session?.mode === "accounts";
  return { who, sub, canSignOut, info: instance.data?.instance };
}

/** The plan and how much of it is used. Only with accounts: a self-hosted server has no plan. */
function PlanItems({ info }: { info?: InstanceInfo }) {
  const { data } = useBox();
  const usage = info?.usage;
  if (!usage) return null;
  const categories = data?.categories.length ?? 0;
  const renews = usage.resets_at ? new Date(usage.resets_at).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>
          <p>{usage.messages_limit != null ? `${num(usage.messages_used)} of ${num(usage.messages_limit)} posts` : `${num(usage.messages_used)} posts`}{renews ? `, until ${renews}` : " this month"}</p>
          <p>{usage.inboxes_limit != null ? `${categories} of ${usage.inboxes_limit} categories` : `${categories} ${categories === 1 ? "category" : "categories"}`}</p>
        </DropdownMenuLabel>
        <DropdownMenuItem asChild><Link to="/settings?tab=plan"><RiBankCardLine />Plan and usage<DropdownMenuShortcut>{info.read_only ? "Read only" : capital(usage.name)}</DropdownMenuShortcut></Link></DropdownMenuItem>
      </DropdownMenuGroup>
    </>
  );
}

export function AccountButton() {
  const { who, sub, canSignOut, info } = useWho();
  const state = notificationState(useNotifications());
  const logout = useSignOut();
  const tour = useTour();
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" data-tour="account" aria-label={`Account: ${who}`} title={who}>
          <Avatar><AvatarFallback>{who.slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>
        </Button>
      </DropdownMenuTrigger>
      {/* w-fit is what the nav-user block gives this menu, which is otherwise as narrow as its button. */}
      <DropdownMenuContent className="w-fit" align="end" sideOffset={4}>
        <DropdownMenuLabel>
          <div className="grid text-left text-sm leading-tight"><span className="truncate font-medium text-foreground">{who}</span><span className="truncate text-xs">{sub}</span></div>
        </DropdownMenuLabel>
        <PlanItems info={info} />
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem asChild><Link to="/settings"><RiSettingsLine />Account settings</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link to="/notifications"><RiNotificationLine />Notifications<DropdownMenuShortcut>{state}</DropdownMenuShortcut></Link></DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><RiSunLine />Theme</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
                <DropdownMenuRadioItem value="light"><RiSunLine />Light</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark"><RiMoonLine />Dark</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="system"><RiComputerLine />System</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {tour && <DropdownMenuItem onSelect={() => tour.replay()}><RiCompassLine />Take the tour</DropdownMenuItem>}
          <DropdownMenuItem asChild><a href={SUPPORT_URL} target="_blank" rel="noopener"><RiQuestionLine />Help and support</a></DropdownMenuItem>
          {canSignOut && <DropdownMenuItem onSelect={() => void logout()}><RiLogoutBoxRLine />Sign out</DropdownMenuItem>}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
