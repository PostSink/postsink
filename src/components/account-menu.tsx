// The avatar at the top right and what it opens: who is signed in and on what plan, then Account settings, Notifications,
// the theme, Take the tour, Help and support, and Sign out. On a computer it is a menu under the avatar; on a phone, a screen of its own.

import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bell, ChevronRight, CircleHelp, ExternalLink, Compass, LogOut, Settings, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Identicon } from "@/components/identicon";
import { useTour } from "@/components/tour";
import { ThemeSwitch, notificationState, useNotifications } from "@/components/device-controls";
import { useIsMobile } from "@/hooks/use-mobile";
import { api, useInboxes, useSession } from "@/lib/api";
import { useSignOut } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { InstanceInfo } from "@shared/types";

export const SUPPORT_URL = "https://postsink.com/support";

const capital = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
const num = (n: number) => n.toLocaleString("en-US");

/** Who is signed in, in words, and the seed for their avatar. */
function useWho() {
  const { data: session } = useSession();
  // With accounts, the plan. Asked without Cloudflare lookups, which are slow and not needed.
  const instance = useQuery<{ instance: InstanceInfo }>({ queryKey: ["instance", "local"], queryFn: () => api("/instance?local=1"), enabled: session?.mode === "accounts" });
  const who = session?.email ?? (session?.mode === "access" ? "Cloudflare Access" : "Owner");
  const sub = session?.mode === "accounts" ? "PostSink Cloud" : `${window.location.host} · v${session?.version ?? ""}`;
  const canSignOut = session?.mode === "password" || session?.mode === "accounts";
  return { who, sub, seed: session?.email ?? window.location.host, canSignOut, info: instance.data?.instance };
}

/** The plan and how much of it is used. Only with accounts: a self-hosted server has no plan. */
function PlanCard({ info, onGo }: { info?: InstanceInfo; onGo: () => void }) {
  const { data } = useInboxes();
  const usage = info?.usage;
  if (!usage) return null;
  const inboxes = data?.inboxes.length ?? 0;
  const renews = usage.resets_at ? new Date(usage.resets_at).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : null;
  return (
    <div className="rounded-[14px] bg-muted p-3.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="rounded-full border border-primary/35 bg-tint px-2 py-0.5 text-xs font-semibold text-primary">{info.read_only ? "Read only" : `${capital(usage.name)} plan`}</span>
        <Link to="/settings?tab=plan" onClick={onGo} className="font-semibold text-primary hover:underline">Plan and usage</Link>
      </div>
      <p className="mt-2 text-muted-foreground">
        {usage.messages_limit != null ? `${num(usage.messages_used)} of ${num(usage.messages_limit)} messages` : `${num(usage.messages_used)} messages`}
        {renews ? `, until ${renews}` : " this month"}
      </p>
      <p className="text-muted-foreground">{usage.inboxes_limit != null ? `${inboxes} of ${usage.inboxes_limit} categories` : `${inboxes} ${inboxes === 1 ? "category" : "categories"}`}</p>
    </div>
  );
}

const row = "flex min-h-[52px] w-full cursor-pointer items-center gap-3.5 rounded-xl px-3.5 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 [&>svg:first-child]:size-5 [&>svg:first-child]:shrink-0 [&>svg:first-child]:text-muted-foreground";
const end = "ml-auto flex items-center gap-1.5 text-[13px] text-muted-foreground [&_svg]:size-4";

/** What the avatar opens. `close` puts the menu or the screen away, as a link is followed. */
function AccountPanel({ close, phone }: { close: () => void; phone: boolean }) {
  const { who, sub, seed, canSignOut, info } = useWho();
  const n = useNotifications();
  const logout = useSignOut();
  const tour = useTour();
  const group = (children: ReactNode) => phone ? <div className="rounded-2xl border bg-card p-1">{children}</div> : <div>{children}</div>;
  const state = notificationState(n);
  return (
    <div className={cn("flex flex-col", phone ? "gap-3.5 px-4 pb-6" : "gap-1 p-2")}>
      <div className={cn("flex items-center", phone ? "flex-col gap-1.5 pt-2 pb-2 text-center" : "gap-3.5 px-3.5 pt-3.5 pb-3")}>
        <Identicon seed={seed} className={phone ? "size-[72px]" : "size-[52px]"} />
        <div className="min-w-0 flex-1">
          <p className={cn("truncate font-semibold", phone ? "mt-1.5 text-lg" : "text-[15px]")} title={who}>{who}</p>
          <p className="truncate text-sm text-muted-foreground">{sub}</p>
        </div>
      </div>
      <div className={phone ? "" : "px-1.5 pb-2"}><PlanCard info={info} onGo={close} /></div>
      {group(
        <>
          <Link to="/settings" onClick={close} className={row}><Settings />Account settings{phone && <span className={end}><ChevronRight /></span>}</Link>
          <Link to="/notifications" onClick={close} className={row}><Bell />Notifications<span className={end}>{state}<ChevronRight /></span></Link>
          <div className="px-3.5 pt-2.5 pb-3">
            <p className="mb-2 text-xs font-semibold text-muted-foreground">Theme</p>
            <ThemeSwitch />
          </div>
        </>,
      )}
      {!phone && <div className="mx-2 my-1 h-px bg-border" />}
      {group(
        <>
          {tour && <button type="button" onClick={() => { close(); tour.replay(); }} className={row}><Compass />Take the tour</button>}
          <a href={SUPPORT_URL} target="_blank" rel="noopener" onClick={close} className={row}><CircleHelp />Help and support<span className={end}><ExternalLink /></span></a>
          {canSignOut && <button type="button" onClick={() => void logout()} className={row}><LogOut />Sign out</button>}
        </>,
      )}
    </div>
  );
}

/** The avatar button, and the menu or screen it opens. */
export function AccountButton({ className }: { className?: string }) {
  const phone = useIsMobile();
  const [open, setOpen] = useState(false);
  const { who, seed } = useWho();
  const close = () => setOpen(false);
  const button = (
    <Button type="button" variant="ghost" data-tour="account" className={cn("size-11 shrink-0 rounded-full p-0 aria-expanded:ring-3 aria-expanded:ring-primary/35", className)} aria-label={`Account: ${who}`} title={who} onClick={phone ? () => setOpen(true) : undefined}>
      <Identicon seed={seed} className={phone ? "size-8" : "size-9"} />
    </Button>
  );
  if (phone) {
    return (
      <>
        {button}
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="right" showCloseButton={false} className="w-full gap-0 overflow-y-auto bg-background data-[side=right]:w-full data-[side=right]:sm:max-w-full">
            <div className="sticky top-0 z-10 flex h-[60px] shrink-0 items-center bg-background px-2">
              <Button variant="ghost" className="size-11 rounded-[10px]" onClick={close} aria-label="Close"><X className="size-[22px]" /></Button>
              <SheetTitle className="flex-1 pr-11 text-center text-base font-semibold">Account</SheetTitle>
            </div>
            <SheetDescription className="sr-only">Your plan, account settings, notifications, theme and help.</SheetDescription>
            <AccountPanel close={close} phone />
          </SheetContent>
        </Sheet>
      </>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="max-h-(--radix-popover-content-available-height) w-[372px] overflow-y-auto rounded-[20px] p-0 shadow-xl">
        <AccountPanel close={close} phone={false} />
      </PopoverContent>
    </Popover>
  );
}
