import { useMemo, useState } from "react";
import { RiArrowRightSLine, RiSearchLine } from "@remixicon/react";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";
import { searchPayload } from "@shared/message-view";

const LONG = 400;
const isUrl = (v: string) => /^https?:\/\/[^\s<>"]+$/.test(v);

/** A value that isn't an object or a list. Links are shown as their full address, so nothing can disguise where one goes. */
export function Leaf({ value, links }: { value: unknown; links: boolean }) {
  const [all, setAll] = useState(false);
  if (typeof value !== "string") return <span className="font-mono text-xs text-amber-700 dark:text-amber-400">{String(value)}</span>;
  if (!value) return <span className="text-muted-foreground">empty</span>;
  if (links && isUrl(value)) return <a href={value} target="_blank" rel="noopener noreferrer" className="break-all underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground">{value}</a>;
  const cut = !all && value.length > LONG;
  return (
    <span className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
      {cut ? `${value.slice(0, LONG)}…` : value}
      {value.length > LONG && <button type="button" className="ml-2 text-xs font-medium text-muted-foreground underline" onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>}
    </span>
  );
}

/** What a closed branch is, in a few words. */
function hint(v: object): string {
  const o = v as Record<string, unknown>;
  const name = o.full_name ?? o.title ?? o.name ?? o.login ?? o.message;
  return typeof name === "string" ? name.split("\n")[0] : "";
}

function Node({ name, value, links, startOpen }: { name: string; value: unknown; links: boolean; startOpen?: boolean }) {
  const [open, setOpen] = useState(!!startOpen);
  if (value === null || typeof value !== "object") {
    return (
      <li className="flex flex-wrap gap-x-2 py-1 pl-5">
        <span className="font-mono text-xs text-muted-foreground">{name}</span>
        <span className="min-w-0 flex-1 basis-40"><Leaf value={value} links={links} /></span>
      </li>
    );
  }
  const list = Array.isArray(value);
  const entries = Object.entries(value);
  return (
    <li className="py-0.5">
      <button type="button" className="flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-md text-left hover:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent" aria-expanded={open} disabled={!entries.length} onClick={() => setOpen(!open)}>
        <RiArrowRightSLine className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90", !entries.length && "opacity-30")} />
        <span className="font-mono text-xs font-medium">{name}</span>
        <span className="shrink-0 font-mono text-xs text-muted-foreground">{list ? `[${entries.length}]` : `{${entries.length}}`}</span>
        {!open && <span className="min-w-0 truncate text-xs text-muted-foreground">{hint(value)}</span>}
      </button>
      {/* Children exist only while open, so a big payload doesn't turn into thousands of elements. */}
      {open && <ul className="ml-2 border-l pl-2">{entries.map(([k, v]) => <Node key={k} name={k} value={v} links={links} />)}</ul>}
    </li>
  );
}

export const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The tree, or what a search found. */
export function TreeBody({ entries, data, query, links }: { entries: [string, unknown][]; data: object; query: string; links: boolean }) {
  const hits = useMemo(() => (query.trim() ? searchPayload(data, query) : []), [data, query]);
  if (query.trim()) {
    return (
      <div className="p-2 text-sm">
        <p className="px-2 py-1 text-xs text-muted-foreground">{hits.length ? `${plural(hits.length, "match", "matches")}${hits.length >= 60 ? " (the first 60)" : ""} for “${query.trim()}”` : `Nothing matches “${query.trim()}”`}</p>
        <ul>
          {hits.map((h) => (
            <li key={h.path} className="flex flex-wrap gap-x-2.5 rounded-md px-2 py-1.5">
              <span className="font-mono text-xs font-medium break-all">{h.path}</span>
              <span className="min-w-0 flex-1 basis-44"><Leaf value={h.value} links={links} /></span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return <ul className="p-2 text-sm">{entries.map(([k, v]) => <Node key={k} name={k} value={v} links={links} startOpen={entries.length === 1} />)}</ul>;
}

export function Find({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <InputGroup>
      <InputGroupAddon><RiSearchLine /></InputGroupAddon>
      <InputGroupInput type="search" placeholder="Find a key or value" aria-label="Find in the payload" value={value} onChange={(e) => onChange(e.target.value)} />
    </InputGroup>
  );
}

