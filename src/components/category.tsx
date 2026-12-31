// Categories as they are shown: a dot, a chip, a list to pick from, and the small form that makes or renames one.

import { useEffect, useState } from "react";
import { Check, Loader2, Minus, Plus, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, MAIL_KEYS, useApiMutation, useBox } from "@/lib/api";
import { categoryStyle } from "@/lib/categories";
import { cn } from "@/lib/utils";
import { CATEGORY_COLORS, type Category, type CategoryColor } from "@shared/sources";

export function CategoryDot({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden className={cn("cat-dot size-2 shrink-0 rounded-full", className)} style={categoryStyle(color)} />;
}

export function CategoryChip({ category, onRemove, className }: { category: Category; onRemove?: () => void; className?: string }) {
  return (
    <span className={cn("cat-chip inline-flex h-5 max-w-40 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium", className)} style={categoryStyle(category.color)}>
      <span className="truncate">{category.name}</span>
      {onRemove && <button type="button" aria-label={`Remove ${category.name}`} onClick={onRemove} className="-mr-0.5 grid size-4 cursor-pointer place-items-center rounded outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring max-md:size-6"><X className="size-3" /></button>}
    </span>
  );
}

/** Makes a category in the one inbox; the answer is the new one. */
export function useCreateCategory() {
  const inbox = useBox().data?.inbox;
  return useApiMutation((v: { name: string; color?: CategoryColor }) => api<{ category: Category }>(`/inboxes/${inbox!.id}/categories`, { method: "POST", body: v }).then((r) => r.category), [["inbox"], ["instance"]]);
}

/** `category`: the one to change; without it, a new one. */
export function CategoryDialog({ open, category, onClose }: { open: boolean; category?: Category; onClose: (made?: Category) => void }) {
  const box = useBox().data;
  const [name, setName] = useState("");
  const [color, setColor] = useState<CategoryColor>("blue");
  const create = useCreateCategory();
  const patch = useApiMutation((v: { name: string; color: CategoryColor }) => api(`/inboxes/${box!.inbox!.id}/categories/${category!.id}`, { method: "PATCH", body: v }), [...MAIL_KEYS]);
  // The colour used least, to begin with, so that new ones are told apart.
  useEffect(() => {
    if (!open) return;
    const used = (c: CategoryColor) => box?.categories.filter((x) => x.color === c).length ?? 0;
    setName(category?.name ?? "");
    setColor(category?.color ?? [...CATEGORY_COLORS].sort((a, b) => used(a) - used(b))[0]);
  }, [open, category?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = create.isPending || patch.isPending;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const made = category ? void (await patch.mutateAsync({ name: name.trim(), color })) : await create.mutateAsync({ name: name.trim(), color });
      toast.success(category ? "Category saved" : `${name.trim()} is ready`);
      onClose(made ?? undefined);
    } catch (err) { toast.error((err as Error).message); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{category ? "Edit category" : "New category"}</DialogTitle>
            <DialogDescription>{category ? "Rules that use it keep working." : "A label for posts. A post can have several, or none."}</DialogDescription>
          </DialogHeader>
          <label className="grid gap-1.5 text-xs font-medium">Name
            <Input autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Leads" className="max-md:h-10" />
          </label>
          <div className="grid gap-1.5">
            <span className="text-xs font-medium">Colour</span>
            <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1">
              {CATEGORY_COLORS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={c === color} aria-label={c} title={c} onClick={() => setColor(c)} className={cn("grid size-7 cursor-pointer place-items-center rounded-md border border-transparent outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-md:size-10", c === color ? "border-foreground/60 bg-muted" : "hover:bg-muted")}>
                  <CategoryDot color={c} className="size-3.5" />
                </button>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="max-md:h-10" onClick={() => onClose()}>Cancel</Button>
            <Button type="submit" className="max-md:h-10" disabled={!name.trim() || busy}>{busy && <Loader2 className="animate-spin" />}{category ? "Save" : "Create category"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Whether a category is on: for several posts at once, on some of them is "some". */
export type On = boolean | "some";

/** Find a category, tick it, or type a name that isn't there yet and make it. */
export function CategoryList({ on, onToggle, onCreated, autoFocus }: { on: (id: string) => On; onToggle: (category: Category, to: boolean) => void; onCreated: (category: Category) => void; autoFocus?: boolean }) {
  const categories = useBox().data?.categories ?? [];
  const [find, setFind] = useState("");
  const create = useCreateCategory();
  const typed = find.trim();
  const shown = categories.filter((c) => c.name.toLowerCase().includes(typed.toLowerCase()));
  const exact = categories.some((c) => c.name.toLowerCase() === typed.toLowerCase());
  const make = async () => {
    try { const made = await create.mutateAsync({ name: typed }); setFind(""); onCreated(made); } catch (e) { toast.error((e as Error).message); }
  };
  const item = "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-muted focus-visible:bg-muted max-md:h-11";
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input autoFocus={autoFocus} value={find} maxLength={40} onChange={(e) => setFind(e.target.value)} placeholder={categories.length ? "Find or make a category" : "Name your first category"} aria-label="Find or make a category" className="h-7 pl-8 max-md:h-10"
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (typed && !exact && !shown.length) void make();
            else if (typed && shown.length) onToggle(shown[0], on(shown[0].id) !== true);
          }} />
      </div>
      <div className="mt-1 max-h-64 overflow-y-auto">
        {shown.map((c) => {
          const state = on(c.id);
          return (
            <button key={c.id} type="button" role="checkbox" aria-checked={state === "some" ? "mixed" : state} onClick={() => onToggle(c, state !== true)} className={item}>
              <CategoryDot color={c.color} /><span className="min-w-0 flex-1 truncate">{c.name}</span>
              {state === true && <Check className="size-4 text-primary" />}{state === "some" && <Minus className="size-4 text-muted-foreground" />}
            </button>
          );
        })}
        {typed && !exact && <button type="button" onClick={() => void make()} disabled={create.isPending} className={item}>{create.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}<span className="min-w-0 flex-1 truncate">Create “{typed}”</span></button>}
        {!categories.length && !typed && <p className="px-2 py-2 text-xs text-muted-foreground">You have no categories yet.</p>}
      </div>
    </div>
  );
}

/** Chosen categories as chips, with a list to add to them. For forms. */
export function CategoryField({ value, onChange, label = "Categories", one }: { value: string[]; onChange: (ids: string[]) => void; label?: string; one?: boolean }) {
  const categories = useBox().data?.categories ?? [];
  const [open, setOpen] = useState(false);
  const chosen = value.flatMap((id) => categories.find((c) => c.id === id) ?? []);
  const set = (id: string, to: boolean) => { onChange(!to ? value.filter((x) => x !== id) : one ? [id] : [...value.filter((x) => x !== id), id]); if (one) setOpen(false); };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div role="group" aria-label={label} className="flex min-h-8 w-full flex-wrap items-center gap-1 rounded-lg border border-input bg-card px-1.5 py-1 has-[button:focus-visible]:border-ring has-[button:focus-visible]:ring-3 has-[button:focus-visible]:ring-ring/50 max-md:min-h-10 dark:bg-input/30">
        {chosen.map((c) => <CategoryChip key={c.id} category={c} onRemove={() => set(c.id, false)} />)}
        <PopoverTrigger asChild>
          <button type="button" className="h-5.5 min-w-24 flex-1 cursor-pointer rounded px-1 text-left text-muted-foreground outline-none! max-md:h-8">{chosen.length ? (one ? "Change" : "Add another") : one ? "None" : "Choose a category"}</button>
        </PopoverTrigger>
      </div>
      <PopoverContent align="start" className="w-64 gap-0 p-1.5">
        <CategoryList autoFocus on={(id) => value.includes(id)} onToggle={(c, to) => set(c.id, to)} onCreated={(c) => set(c.id, true)} />
      </PopoverContent>
    </Popover>
  );
}
