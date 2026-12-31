// The sidebar: folders of posts and the categories they are filed under. What isn't mail (Insights, Inbox settings) is pinned
// at the bottom, so a long list of categories scrolls and never moves it.

import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { AlertTriangle, Archive, BarChart3, Inbox, PanelLeftClose, PanelLeftOpen, Plus, ShieldAlert, SlidersHorizontal, Star, Trash2, X, type LucideIcon } from "lucide-react";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { BrandLogo } from "@/components/brand-mark";
import { CategoryDialog, CategoryDot } from "@/components/category";
import { countLabel, useBox, useInboxes, useInstance } from "@/lib/api";
import { pathFor, readPath, SETTINGS_PATH, type View } from "@/lib/scope";
import { cn } from "@/lib/utils";

export const BRAND = "PostSink";

export const MAIL_TITLES: Record<Exclude<View, "insights">, string> = { messages: "All Posts", starred: "Starred", archived: "Archived", spam: "Spam", trash: "Trash", failed: "Relay failed" };
const FOLDERS: [Exclude<View, "insights">, LucideIcon][] = [["messages", Inbox], ["starred", Star], ["archived", Archive], ["spam", ShieldAlert], ["trash", Trash2], ["failed", AlertTriangle]];

/** One line of the sidebar: the stock 32px, a finger high in the phone's menu, and just its icon when the sidebar is a rail. */
function NavRow({ to, name, mark, active, count = 0, bad, rail, ...rest }: { to: string; name: string; mark: React.ReactNode; active: boolean; count?: number; bad?: boolean; rail: boolean } & { "data-tour"?: string }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={count ? `${name}, ${countLabel(count)}` : name} className="gap-2.5 rounded-lg px-2.5 max-md:h-11 data-active:font-semibold data-active:[&>svg]:text-primary [&>svg]:text-muted-foreground">
        <Link to={to} aria-current={active ? "page" : undefined} aria-label={count ? `${name}, ${count}` : name} {...rest}>
          {mark}
          <span className={cn("min-w-0 flex-1 truncate", rail && "sr-only")}>{name}</span>
          {count > 0 && (rail
            ? <span aria-hidden className={cn("absolute top-1 right-1 size-1.5 rounded-full", bad ? "bg-destructive" : "bg-primary")} />
            : <span className={cn("shrink-0 text-xs font-normal tabular-nums", bad ? "font-semibold text-destructive" : "text-muted-foreground")}>{countLabel(count)}</span>)}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

export function AppSidebar() {
  const inboxes = useInboxes().data?.inboxes ?? [];
  const box = useBox().data;
  const readOnly = !!useInstance().data?.instance.read_only;
  const { pathname } = useLocation();
  const { state, isMobile, setOpenMobile, toggleSidebar } = useSidebar();
  const rail = state === "collapsed" && !isMobile;
  const [adding, setAdding] = useState(false);

  // On a phone the sidebar covers the page, so going somewhere closes it. A tapped link closes it at once: the address
  // only changes once the next page's code has arrived. The effect is for moving by other means, such as Back.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  const closeOnLink = (e: React.MouseEvent) => { if ((e.target as Element).closest("a")) setOpenMobile(false); };

  const here = readPath(pathname);
  const sum = (of: (s: (typeof inboxes)[number]["stats"]) => number) => inboxes.reduce((n, i) => n + of(i.stats), 0);
  const counts: Partial<Record<View, number>> = { messages: sum((s) => s.unread), spam: sum((s) => s.spam), failed: sum((s) => s.relay_failed ?? 0) };
  const categories = box?.categories ?? [];
  const toggle = isMobile ? "Close menu" : rail ? "Expand sidebar" : "Collapse sidebar";

  return (
    <Sidebar collapsible="icon">
      <div className="flex h-full min-h-0 flex-col" onClick={closeOnLink}>
        <SidebarHeader className={cn("h-12 shrink-0 flex-row items-center gap-0 py-0 max-md:h-14", rail ? "px-3" : "px-2")}>
          {!rail && <Link to="/mail" aria-label={`${BRAND}: all posts`} className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden pl-2 font-semibold tracking-tight whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"><BrandLogo />{BRAND}</Link>}
          <Button variant="ghost" size="icon" className="shrink-0 text-muted-foreground max-md:size-11" onClick={toggleSidebar} aria-expanded={!rail} aria-label={toggle} title={toggle}>
            {isMobile ? <X /> : rail ? <PanelLeftOpen /> : <PanelLeftClose />}
          </Button>
        </SidebarHeader>

        <nav aria-label="Folders" data-tour="folders" className={cn("shrink-0 pt-2", rail ? "px-3" : "px-2")}>
          <SidebarMenu className="gap-px">
            {FOLDERS.map(([view, Icon]) => <NavRow key={view} to={pathFor(view)} name={MAIL_TITLES[view]} mark={<Icon />} active={view === here.view && !here.category} count={counts[view]} bad={view === "failed"} rail={rail} />)}
          </SidebarMenu>
        </nav>

        <div data-tour="categories" className="flex min-h-0 flex-1 flex-col">
          <div className={cn("mt-3 flex h-7 shrink-0 items-center max-md:h-11", rail ? "mx-3 mt-2 border-t" : "pr-2 pl-4.5")}>
            {!rail && <>
              <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">Categories</h2>
              {!readOnly && <Button variant="ghost" size="icon-sm" className="text-muted-foreground max-md:size-11" aria-label="New category" title="New category" onClick={() => setAdding(true)}><Plus className="size-3.5" /></Button>}
            </>}
          </div>
          <SidebarContent className={cn("gap-0 pb-2", rail ? "px-3" : "px-2")}>
            <nav aria-label="Categories">
              <SidebarMenu className="gap-px">
                {categories.map((c) => <NavRow key={c.id} to={pathFor("messages", c.id)} name={c.name} mark={<span className="grid size-4 shrink-0 place-items-center"><CategoryDot color={c.color} /></span>} active={here.view !== "insights" && c.id === here.category} count={c.unread} rail={rail} />)}
              </SidebarMenu>
              {box && !categories.length && !rail && <p className="px-2.5 py-1 text-xs text-muted-foreground">None yet</p>}
            </nav>
          </SidebarContent>
        </div>

        <SidebarFooter className={cn("shrink-0 border-t py-2", rail ? "px-3" : "px-2")}>
          <nav aria-label="Inbox">
            <SidebarMenu className="gap-px">
              <NavRow to="/insights" name="Insights" mark={<BarChart3 />} active={here.view === "insights"} rail={rail} data-tour="insights-link" />
              <NavRow to={SETTINGS_PATH} name="Inbox settings" mark={<SlidersHorizontal />} active={pathname.startsWith(SETTINGS_PATH)} rail={rail} data-tour="inbox-settings-link" />
            </SidebarMenu>
          </nav>
        </SidebarFooter>
      </div>
      <SidebarRail />
      <CategoryDialog open={adding} onClose={() => setAdding(false)} />
    </Sidebar>
  );
}
