// The bar along the top: the sidebar's button and the search at the left, the avatar at the right.

import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { RiSearchLine } from "@remixicon/react";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { AccountButton } from "@/components/account-menu";
import { useBox } from "@/lib/api";
import { pathFor, readPath } from "@/lib/scope";

const TITLES = { messages: "all posts", starred: "starred", archived: "archived", spam: "spam", trash: "trash", failed: "relay failed" } as const;

/** The search box. In the mail views it filters as you type (kept in `?q=`); elsewhere, Enter searches the posts. */
function SearchBox() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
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
    <form role="search" onSubmit={submit} data-tour="search" className="w-full max-w-sm">
      <InputGroup>
        <InputGroupAddon><RiSearchLine /></InputGroupAddon>
        <InputGroupInput ref={input} type="search" value={text} onChange={(e) => change(e.target.value)} placeholder={placeholder} aria-label="Search posts" enterKeyHint="search" />
        <InputGroupAddon align="inline-end"><Kbd aria-hidden>/</Kbd></InputGroupAddon>
      </InputGroup>
    </form>
  );
}

/** The header of shadcn's mail block (sidebar-09), with the search in it and the account at its end. */
export function TopBar() {
  return (
    <header className="sticky top-0 z-10 flex shrink-0 items-center gap-2 border-b bg-background p-4">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
      <SearchBox />
      <div className="ml-auto"><AccountButton /></div>
    </header>
  );
}
