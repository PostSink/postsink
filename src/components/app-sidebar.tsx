// The sidebar, as shadcn's sidebar-07 block has it: folders of posts and the categories they are filed under. What isn't
// mail (Insights, Inbox settings) is in its footer, so a long list of categories scrolls and never moves it.

import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { RiAddLine, RiAlertLine, RiArchiveLine, RiBarChartLine, RiDeleteBinLine, RiEqualizerLine, RiInboxLine, RiSpamLine, RiStarLine, type RemixiconComponentType } from "@remixicon/react";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuBadge,
  SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar,
} from "@/components/ui/sidebar";
import { BrandMark } from "@/components/brand-mark";
import { CategoryDialog, CategoryDot } from "@/components/category";
import { countLabel, useAhead, useBox, useInboxes, useInstance, type MessageFilters } from "@/lib/api";
import { pathFor, readPath, SETTINGS_PATH, type View } from "@/lib/scope";

export const BRAND = "PostSink";

export const MAIL_TITLES: Record<Exclude<View, "insights">, string> = { messages: "All Posts", starred: "Starred", archived: "Archived", spam: "Spam", trash: "Trash", failed: "Relay failed" };
const FOLDERS: [Exclude<View, "insights">, RemixiconComponentType][] = [["messages", RiInboxLine], ["starred", RiStarLine], ["archived", RiArchiveLine], ["spam", RiSpamLine], ["trash", RiDeleteBinLine], ["failed", RiAlertLine]];

function NavItem({ to, name, icon, active, count = 0, list, ...rest }: { to: string; name: string; icon: React.ReactNode; active: boolean; count?: number; list?: MessageFilters } & { "data-tour"?: string }) {
  const { isMobile } = useSidebar();
  const ahead = useAhead({ list });
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild size={isMobile ? "lg" : "default"} isActive={active} tooltip={count ? `${name}, ${countLabel(count)}` : name}>
        <Link to={to} aria-current={active ? "page" : undefined} aria-label={count ? `${name}, ${count}` : name} {...ahead} {...rest}>{icon}<span>{name}</span></Link>
      </SidebarMenuButton>
      {count > 0 && <SidebarMenuBadge aria-hidden>{countLabel(count)}</SidebarMenuBadge>}
    </SidebarMenuItem>
  );
}

export function AppSidebar() {
  const inboxes = useInboxes().data?.inboxes ?? [];
  const box = useBox().data;
  const readOnly = !!useInstance().data?.instance.read_only;
  const { pathname } = useLocation();
  const { setOpenMobile } = useSidebar();
  const [adding, setAdding] = useState(false);

  // On a phone the sidebar covers the page, so going somewhere closes it. A tapped link closes it at once: the address
  // only changes once the next page's code has arrived. The effect is for moving by other means, such as Back.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  const closeOnLink = (e: React.MouseEvent) => { if ((e.target as Element).closest("a")) setOpenMobile(false); };

  const here = readPath(pathname);
  const sum = (of: (s: (typeof inboxes)[number]["stats"]) => number) => inboxes.reduce((n, i) => n + of(i.stats), 0);
  const counts: Partial<Record<View, number>> = { messages: sum((s) => s.unread), spam: sum((s) => s.spam), failed: sum((s) => s.relay_failed ?? 0) };
  const categories = box?.categories ?? [];

  return (
    <Sidebar collapsible="icon" onClick={closeOnLink}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/mail" aria-label={`${BRAND}: all posts`}>
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground"><BrandMark /></div>
                <span className="truncate font-medium">{BRAND}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup role="navigation" aria-label="Folders" data-tour="folders">
          <SidebarGroupContent>
            <SidebarMenu>
              {FOLDERS.map(([view, Icon]) => <NavItem key={view} to={pathFor(view)} name={MAIL_TITLES[view]} icon={<Icon />} active={view === here.view && !here.category} count={counts[view]} list={{ folder: view === "messages" ? "inbox" : view }} />)}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup role="navigation" aria-label="Categories" data-tour="categories">
          <SidebarGroupLabel>Categories</SidebarGroupLabel>
          {!readOnly && <SidebarGroupAction aria-label="New category" title="New category" onClick={() => setAdding(true)}><RiAddLine /></SidebarGroupAction>}
          <SidebarGroupContent>
            <SidebarMenu>
              {categories.map((c) => <NavItem key={c.id} to={pathFor("messages", c.id)} name={c.name} icon={<CategoryDot color={c.color} />} active={here.view !== "insights" && c.id === here.category} count={c.unread} list={{ category: c.id, folder: "inbox" }} />)}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <NavItem to="/insights" name="Insights" icon={<RiBarChartLine />} active={here.view === "insights"} data-tour="insights-link" />
          <NavItem to={SETTINGS_PATH} name="Inbox settings" icon={<RiEqualizerLine />} active={pathname.startsWith(SETTINGS_PATH)} data-tour="inbox-settings-link" />
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
      <CategoryDialog open={adding} onClose={() => setAdding(false)} />
    </Sidebar>
  );
}
