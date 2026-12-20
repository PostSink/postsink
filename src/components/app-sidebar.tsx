import { useEffect } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AlertTriangle, Archive, BarChart3, ChevronsUpDown, Inbox, PanelLeftClose, PanelLeftOpen, Plus, ShieldAlert, SlidersHorizontal, Star, Trash2, X, type LucideIcon } from "lucide-react";
import { Sidebar, SidebarContent, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { BrandLogo } from "@/components/brand-mark";
import { InboxDot, inboxHue } from "@/components/inbox-dot";
import { countLabel, useInboxes } from "@/lib/api";
import { kindMeta } from "@/lib/kinds";
import { pathFor, readPath, type View } from "@/lib/scope";
import { cn } from "@/lib/utils";
import type { InboxWithStats } from "@shared/types";

export const BRAND = "PostSink";

const NAV: [View, string, LucideIcon][] = [
  ["insights", "Insights", BarChart3], ["messages", "Messages", Inbox], ["starred", "Starred", Star], ["archived", "Archived", Archive], ["spam", "Spam", ShieldAlert], ["trash", "Trash", Trash2], ["failed", "Relay failed", AlertTriangle],
];

/** A row of the sidebar: 44px high, nudging right when pointed at, and a square when the sidebar is a rail. */
const ROW = "relative h-11 gap-3 rounded-[10px] px-[13px] transition-[translate,background-color,width,height,padding] hover:translate-x-0.5 group-data-[collapsible=icon]:size-11! group-data-[collapsible=icon]:p-[13px]!";

const label = (rail: boolean) => cn("min-w-0 flex-1 truncate transition-opacity duration-250", rail && "opacity-0");

const INBOX_KEY = "postsink.inbox";
const recalledInbox = () => { try { return sessionStorage.getItem(INBOX_KEY) ?? undefined; } catch { return undefined; } };
const rememberInbox = (id?: string) => { try { if (id) sessionStorage.setItem(INBOX_KEY, id); else sessionStorage.removeItem(INBOX_KEY); } catch { /* storage unavailable: the choice just isn't kept */ } };

/** The inbox whose messages everything below is about, or all of them. */
function Switcher({ inboxes, inbox, rail, onPick }: { inboxes: InboxWithStats[]; inbox?: InboxWithStats; rail: boolean; onPick: (id?: string) => void }) {
  const { isMobile } = useSidebar();
  const name = inbox?.name ?? "All inboxes";
  const sub = inbox ? `${kindMeta(inbox.kind).title}${inbox.status === "paused" ? " · paused" : " inbox"}` : `${inboxes.length} ${inboxes.length === 1 ? "inbox" : "inboxes"}`;
  const choice = (picked: boolean) => cn("h-11 cursor-pointer gap-2.5 rounded-[9px] px-2.5", picked && "bg-muted font-semibold");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" data-tour="inbox-switcher" aria-label={`Switch inbox, now ${name}`} className={cn("flex w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-xl border bg-card text-left outline-none transition-[padding,min-height] focus-visible:ring-3 focus-visible:ring-ring/50", rail ? "min-h-11 p-[3px]" : "min-h-[58px] px-2.5 py-2")}>
          <span className={cn("grid size-9 shrink-0 place-items-center rounded-[10px] font-semibold transition-colors duration-350", !inbox && "bg-primary text-primary-foreground")} style={inbox ? { background: `oklch(0.86 0.08 ${inboxHue(inbox.id)})`, color: "oklch(0.22 0.04 60)" } : undefined}>
            {(inbox?.name ?? BRAND).slice(0, 1).toUpperCase()}
          </span>
          <span className={cn("flex min-w-0 flex-1 flex-col transition-opacity duration-250", rail && "opacity-0")}>
            <span className="truncate font-semibold">{name}</span>
            <span className="truncate text-xs text-muted-foreground">{sub}</span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side={rail && !isMobile ? "right" : "bottom"} className="flex max-h-(--radix-dropdown-menu-content-available-height) w-56 min-w-56 flex-col rounded-[14px] p-1.5">
        {/* New inbox first, so it stays in reach however many inboxes there are: only the list below it scrolls. */}
        <DropdownMenuItem asChild className="h-11 cursor-pointer gap-2.5 rounded-[9px] px-2.5 font-semibold text-primary focus:text-primary">
          <Link to="/inboxes/new"><Plus className="text-primary" /> New inbox</Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <div className="max-h-72 overflow-y-auto">
          <DropdownMenuItem className={choice(!inbox)} onSelect={() => onPick()}>
            <span className="size-2.5 shrink-0 rounded-full bg-foreground" /><span className="flex-1 truncate">All inboxes</span>
          </DropdownMenuItem>
          {inboxes.map((i) => (
            <DropdownMenuItem key={i.id} className={choice(i.id === inbox?.id)} onSelect={() => onPick(i.id)}>
              <InboxDot id={i.id} paused={i.status === "paused"} /><span className="flex-1 truncate">{i.name}</span>
              {i.stats.unread > 0 && <span className="text-xs text-muted-foreground tabular-nums">{countLabel(i.stats.unread)}</span>}
            </DropdownMenuItem>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppSidebar() {
  const { data } = useInboxes();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { state, isMobile, setOpenMobile, toggleSidebar } = useSidebar();
  const rail = state === "collapsed" && !isMobile;

  // On a phone the sidebar covers the page, so going somewhere closes it. A tapped link closes it at once: the address
  // only changes once the next page's code has arrived. The effect is for moving by other means, such as Back.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  const closeOnLink = (e: React.MouseEvent) => { if ((e.target as Element).closest("a")) setOpenMobile(false); };

  const inboxes = data?.inboxes ?? [];
  const here = readPath(pathname);
  // Settings and other pages that aren't about one inbox keep the one last chosen, instead of falling back to all of them.
  const scoped = here.view !== null || pathname.startsWith("/inboxes/");
  useEffect(() => { if (scoped) rememberInbox(here.inbox); }, [scoped, here.inbox]);
  const inbox = inboxes.find((i) => i.id === (scoped ? here.inbox : recalledInbox()));
  const sum = (of: (i: InboxWithStats) => number) => (inbox ? [inbox] : inboxes).reduce((n, i) => n + of(i), 0);
  const counts: Partial<Record<View, number>> = { messages: sum((i) => i.stats.unread), spam: sum((i) => i.stats.spam), failed: sum((i) => i.stats.relay_failed ?? 0) };
  const at = NAV.findIndex(([view]) => view === here.view);

  const pick = (id?: string) => {
    setOpenMobile(false);
    if (here.view) navigate(pathFor(here.view, id));
    else if (pathname.startsWith("/inboxes/")) navigate(id ? `/inboxes/${id}` : "/mail");
    else navigate(pathFor("messages", id));
  };

  return (
    <Sidebar collapsible="icon">
      <div className="contents" onClick={closeOnLink}>
        <SidebarHeader className="gap-1.5 p-3">
          <div className="flex h-11 items-center">
            <Link to="/mail" tabIndex={rail ? -1 : undefined} aria-label={`${BRAND}: messages`} className={cn("flex min-w-0 items-center gap-2.5 overflow-hidden text-[15px] font-semibold tracking-tight whitespace-nowrap transition-opacity duration-250", rail ? "w-0 opacity-0" : "flex-1 pl-1")}><BrandLogo />{BRAND}</Link>
            <Button variant="ghost" className="size-11 shrink-0 rounded-[10px] text-muted-foreground" onClick={toggleSidebar} aria-expanded={!rail} aria-label={isMobile ? "Close menu" : rail ? "Expand sidebar" : "Collapse sidebar"} title={isMobile ? "Close menu" : rail ? "Expand sidebar" : "Collapse sidebar"}>
              {isMobile ? <X /> : rail ? <PanelLeftOpen /> : <PanelLeftClose />}
            </Button>
          </div>
          <Switcher inboxes={inboxes} inbox={inbox} rail={rail} onPick={pick} />
        </SidebarHeader>

        <SidebarContent className="px-3">
          <nav aria-label="Main" data-tour="folders" className="relative mt-1.5">
            <span aria-hidden className={cn("absolute inset-x-0 top-0 h-11 rounded-[10px] border bg-sidebar-accent transition-[translate,opacity] duration-350 ease-fluid", at < 0 && "opacity-0")} style={{ translate: `0 ${Math.max(0, at) * 48}px` }} />
            <SidebarMenu className="gap-1">
              {NAV.map(([view, text, Icon]) => {
                const n = counts[view] ?? 0;
                return (
                  <SidebarMenuItem key={view}>
                    <SidebarMenuButton asChild tooltip={text} className={cn(ROW, view === here.view && "font-semibold hover:bg-transparent")}>
                      <Link to={pathFor(view, inbox?.id)} aria-current={view === here.view ? "page" : undefined} aria-label={n ? `${text}, ${n}` : text}>
                        <Icon />
                        <span className={label(rail)}>{text}</span>
                        {n > 0 && <span className={cn("tabular-nums", rail ? "absolute top-0.5 right-1 text-[10px]" : "text-xs", view === "failed" ? "font-semibold text-destructive" : "text-muted-foreground")}>{n > 99 ? "99+" : n}</span>}
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </nav>

          <div className={cn("grid transition-[grid-template-rows,opacity,visibility] duration-350 ease-fluid", inbox ? "grid-rows-[1fr]" : "invisible grid-rows-[0fr] opacity-0")}>
            <div className="min-h-0 overflow-hidden">
              <div className="mx-1 my-2 h-px bg-sidebar-border" />
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Inbox settings" data-tour="inbox-settings-link" className={cn(ROW, pathname.startsWith("/inboxes/") && "bg-sidebar-accent font-semibold")}>
                    <Link to={inbox ? `/inboxes/${inbox.id}` : "/mail"}><SlidersHorizontal /><span className={label(rail)}>Inbox settings</span></Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </div>
          </div>
        </SidebarContent>

      </div>
      <SidebarRail />
    </Sidebar>
  );
}
