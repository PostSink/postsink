// The bar along the top, like a mail client's: search in the middle, the avatar at the right. On a phone the search is a
// pill with the menu button inside it, and the avatar at its end.

import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Menu, Search, X } from "lucide-react";
import { useSidebar } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { AccountButton } from "@/components/account-menu";
import { useInboxes } from "@/lib/api";
import { pathFor, readPath } from "@/lib/scope";
import { cn } from "@/lib/utils";

const TITLES = { messages: "all messages", starred: "starred", archived: "archived", spam: "spam", trash: "trash", failed: "relay failed" } as const;

/** The search box. In the mail views it filters as you type (kept in `?q=`); elsewhere, Enter searches the messages. */
function SearchBox({ phone }: { phone: boolean }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { setOpenMobile, openMobile } = useSidebar();
  const { data } = useInboxes();
  const here = readPath(pathname);
  const inMail = pathname.startsWith("/mail");
  const inboxId = here.inbox ?? (pathname.startsWith("/categories/") ? pathname.split("/")[2] : undefined);
  const inbox = data?.inboxes.find((i) => i.id === inboxId);
  const view = here.view && here.view !== "insights" ? here.view : "messages";
  const placeholder = `Search ${inbox?.name ?? (inMail ? TITLES[view] : TITLES.messages)}`;

  const q = inMail ? (params.get("q") ?? "") : "";
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q, pathname]);

  const change = (value: string) => {
    setText(value);
    if (!inMail) return;
    setParams((p) => { const next = new URLSearchParams(p); if (value) next.set("q", value); else next.delete("q"); next.delete("m"); return next; }, { replace: true });
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (inMail || !text.trim()) return;
    navigate(`${pathFor("messages", inbox?.id)}?q=${encodeURIComponent(text.trim())}`);
  };

  return (
    <form role="search" onSubmit={submit} data-tour="search"
      className={cn("flex min-w-0 flex-1 items-center gap-1 rounded-full border transition-[background-color,box-shadow,border-color] focus-within:border-border focus-within:bg-card focus-within:shadow-md",
        phone ? "h-[52px] border-border bg-card px-1 shadow-xs" : "h-12 max-w-[720px] border-transparent bg-muted px-1.5")}>
      {phone
        ? <Button type="button" variant="ghost" className="size-11 shrink-0 rounded-full" onClick={() => setOpenMobile(true)} aria-label="Open menu" aria-expanded={openMobile}><Menu className="size-5" /></Button>
        : <span className="grid size-10 shrink-0 place-items-center text-muted-foreground"><Search className="size-[18px]" /></span>}
      <input type="search" value={text} onChange={(e) => change(e.target.value)} placeholder={placeholder} aria-label="Search messages" enterKeyHint="search"
        className="h-full min-w-0 flex-1 bg-transparent px-1 text-[15px] outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden" />
      {text && <Button type="button" variant="ghost" className="size-10 shrink-0 rounded-full text-muted-foreground" onClick={() => change("")} aria-label="Clear search"><X className="size-[18px]" /></Button>}
      {phone && <AccountButton />}
    </form>
  );
}

export function TopBar() {
  const { isMobile } = useSidebar();
  if (isMobile) {
    return (
      <header className="sticky top-0 z-20 shrink-0 bg-background px-3 pt-2.5 pb-2">
        <SearchBox phone />
      </header>
    );
  }
  return (
    <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center gap-4 border-b bg-sidebar px-4">
      <SearchBox phone={false} />
      <AccountButton className="ml-auto" />
    </header>
  );
}
