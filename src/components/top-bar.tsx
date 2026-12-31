// The bar along the top, like a mail client's: search at the left, the avatar at the right. On a phone the search is a
// pill with the menu button inside it, and the avatar at its end.

import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Menu, Search, X } from "lucide-react";
import { useSidebar } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { AccountButton } from "@/components/account-menu";
import { useBox } from "@/lib/api";
import { pathFor, readPath } from "@/lib/scope";
import { cn } from "@/lib/utils";

const TITLES = { messages: "all posts", starred: "starred", archived: "archived", spam: "spam", trash: "trash", failed: "relay failed" } as const;

/** The search box. In the mail views it filters as you type (kept in `?q=`); elsewhere, Enter searches the posts. */
function SearchBox({ phone }: { phone: boolean }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { setOpenMobile, openMobile } = useSidebar();
  const categories = useBox().data?.categories;
  const here = readPath(pathname);
  const inMail = pathname.startsWith("/mail");
  const category = categories?.find((c) => c.id === here.category);
  const view = here.view && here.view !== "insights" ? here.view : "messages";
  const placeholder = `Search ${category?.name ?? (inMail ? TITLES[view] : TITLES.messages)}`;

  const q = inMail ? (params.get("q") ?? "") : "";
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q, pathname]);

  // "/" goes to the search, unless something is being typed or a dialog is open.
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"]')) return;
      if ((e.target as HTMLElement).closest?.("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const change = (value: string) => {
    setText(value);
    if (!inMail) return;
    setParams((p) => { const next = new URLSearchParams(p); if (value) next.set("q", value); else next.delete("q"); next.delete("m"); return next; }, { replace: true });
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (inMail || !text.trim()) return;
    navigate(`${pathFor("messages", category?.id)}?q=${encodeURIComponent(text.trim())}`);
  };

  return (
    <form role="search" onSubmit={submit} data-tour="search"
      className={cn("flex min-w-0 flex-1 items-center border bg-card transition-[box-shadow,border-color] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30",
        phone ? "h-12 rounded-full px-0.5" : "h-8 max-w-[440px] gap-2 rounded-lg px-2.5")}>
      {phone
        ? <Button type="button" variant="ghost" className="size-11 shrink-0 rounded-full" onClick={() => setOpenMobile(true)} aria-label="Open menu" aria-expanded={openMobile}><Menu className="size-5" /></Button>
        : <Search className="size-3.5 shrink-0 text-muted-foreground" />}
      <input ref={input} type="search" value={text} onChange={(e) => change(e.target.value)} placeholder={placeholder} aria-label="Search posts" enterKeyHint="search"
        className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground max-md:px-1 max-md:text-base [&::-webkit-search-cancel-button]:hidden" />
      {text
        ? <Button type="button" variant="ghost" size="icon-xs" className="-mr-1 shrink-0 text-muted-foreground max-md:size-11 max-md:rounded-full" onClick={() => change("")} aria-label="Clear search"><X /></Button>
        : !phone && <kbd aria-hidden className="rounded bg-muted px-1.5 font-mono text-[11px] leading-[18px] text-muted-foreground">/</kbd>}
      {phone && <AccountButton />}
    </form>
  );
}

export function TopBar() {
  const { isMobile } = useSidebar();
  if (isMobile) return <header className="sticky top-0 z-20 shrink-0 bg-background px-3 py-2"><SearchBox phone /></header>;
  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-3 border-b bg-card px-4">
      <SearchBox phone={false} />
      <AccountButton className="ml-auto" />
    </header>
  );
}
