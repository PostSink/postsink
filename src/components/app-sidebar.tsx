import { useEffect } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AlertTriangle, Archive, BarChart3, Inbox, PanelLeftClose, PanelLeftOpen, Plus, ShieldAlert, SlidersHorizontal, Star, Trash2, X, type LucideIcon } from "lucide-react";
import { Sidebar, SidebarContent, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { BrandLogo } from "@/components/brand-mark";
import { InboxDot } from "@/components/inbox-dot";
import { countLabel, useInboxes } from "@/lib/api";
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

const CATEGORY_KEY = "postsink.inbox";
const recalledCategory = () => { try { return sessionStorage.getItem(CATEGORY_KEY) ?? undefined; } catch { return undefined; } };
const rememberCategory = (id?: string) => { try { if (id) sessionStorage.setItem(CATEGORY_KEY, id); else sessionStorage.removeItem(CATEGORY_KEY); } catch { /* storage unavailable: the choice just isn't kept */ } };

/**
 * The categories of the one inbox, the way labels are listed in a mail client: a dot, a name and how many are unread. Picking
 * one narrows whatever folder is open to it; picking it again goes back to every category.
 */
function Categories({ categories, current, rail, onPick }: { categories: InboxWithStats[]; current?: InboxWithStats; rail: boolean; onPick: (id?: string) => void }) {
  return (
    <nav aria-label="Categories" data-tour="inbox-switcher" className="mt-1">
      <div className={cn("flex h-9 items-center gap-1 pl-[13px] transition-opacity duration-250", rail && "pointer-events-none opacity-0")}>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">Categories</span>
        <Button asChild variant="ghost" size="icon" className="size-8 rounded-[9px] text-muted-foreground" tabIndex={rail ? -1 : undefined}>
          <Link to="/categories/new" aria-label="New category" title="New category"><Plus /></Link>
        </Button>
      </div>
      <SidebarMenu className="gap-0.5">
        {categories.map((c) => {
          const picked = c.id === current?.id;
          const n = c.stats.unread;
          return (
            <SidebarMenuItem key={c.id}>
              <SidebarMenuButton tooltip={c.name} aria-pressed={picked} aria-label={n ? `${c.name}, ${n} unread` : c.name} onClick={() => onPick(picked ? undefined : c.id)}
                className={cn(ROW, "h-10 group-data-[collapsible=icon]:size-10!", picked && "bg-sidebar-accent font-semibold")}>
                <span className="grid size-4 shrink-0 place-items-center"><InboxDot id={c.id} paused={c.status === "paused"} /></span>
                <span className={label(rail)}>{c.name}</span>
                {n > 0 && <span className={cn("tabular-nums text-muted-foreground", rail ? "absolute top-0.5 right-1 text-[10px]" : "text-xs")}>{countLabel(n)}</span>}
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
        {categories.length === 0 && (
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip="New category" className={cn(ROW, "h-10 text-muted-foreground")}>
              <Link to="/categories/new"><Plus /><span className={label(rail)}>Add your first category</span></Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
      </SidebarMenu>
    </nav>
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
  // Settings and other pages that aren't about one category keep the one last chosen, instead of falling back to all of them.
  const scoped = here.view !== null || pathname.startsWith("/categories/");
  useEffect(() => { if (scoped) rememberCategory(here.inbox); }, [scoped, here.inbox]);
  const inbox = inboxes.find((i) => i.id === (scoped ? here.inbox : recalledCategory()));
  const sum = (of: (i: InboxWithStats) => number) => (inbox ? [inbox] : inboxes).reduce((n, i) => n + of(i), 0);
  const counts: Partial<Record<View, number>> = { messages: sum((i) => i.stats.unread), spam: sum((i) => i.stats.spam), failed: sum((i) => i.stats.relay_failed ?? 0) };
  const at = NAV.findIndex(([view]) => view === here.view);

  const pick = (id?: string) => {
    setOpenMobile(false);
    if (here.view) navigate(pathFor(here.view, id));
    else if (pathname.startsWith("/categories/")) navigate(id ? `/categories/${id}` : "/mail");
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

          <div className="mx-1 my-2 h-px bg-sidebar-border" />
          <Categories categories={inboxes} current={inbox} rail={rail} onPick={pick} />

          <div className={cn("grid transition-[grid-template-rows,opacity,visibility] duration-350 ease-fluid", inbox ? "grid-rows-[1fr]" : "invisible grid-rows-[0fr] opacity-0")}>
            <div className="min-h-0 overflow-hidden">
              <SidebarMenu className="mt-0.5">
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Category settings" data-tour="inbox-settings-link" className={cn(ROW, pathname.startsWith("/categories/") && "bg-sidebar-accent font-semibold")}>
                    <Link to={inbox ? `/categories/${inbox.id}` : "/mail"}><SlidersHorizontal /><span className={label(rail)}>{inbox ? `${inbox.name} settings` : "Category settings"}</span></Link>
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
