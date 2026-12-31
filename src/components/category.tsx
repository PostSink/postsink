// Categories as they are shown: a dot, a chip, a list to pick from, and the small form that makes or renames one.

import { useEffect, useState } from "react";
import { RiAddLine, RiCircleFill, RiCloseLine } from "@remixicon/react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Labelled } from "@/components/settings-panel";
import { api, MAIL_KEYS, useApiMutation, useBox } from "@/lib/api";
import { categoryStyle } from "@/lib/categories";
import { CATEGORY_COLORS, type Category, type CategoryColor } from "@shared/sources";

/** An icon, so whatever it is in sizes it like any other. */
export function CategoryDot({ color }: { color: string }) {
  return <RiCircleFill aria-hidden style={categoryStyle(color)} />;
}

export function CategoryChip({ category, onRemove }: { category: Category; onRemove?: () => void }) {
  return (
    <Badge variant="outline">
      <CategoryDot color={category.color} />{category.name}
      {onRemove && <button type="button" aria-label={`Remove ${category.name}`} onClick={onRemove}><RiCloseLine className="size-3" /></button>}
    </Badge>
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
      <DialogContent>
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{category ? "Edit category" : "New category"}</DialogTitle>
            <DialogDescription>{category ? "Rules that use it keep working." : "A label for posts. A post can have several, or none."}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Labelled label="Name"><Input autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Leads" /></Labelled>
            <Labelled group label="Colour">
              <Select value={color} onValueChange={(c) => setColor(c as CategoryColor)}>
                <SelectTrigger aria-label="Colour"><SelectValue /></SelectTrigger>
                <SelectContent>{CATEGORY_COLORS.map((c) => <SelectItem key={c} value={c}><CategoryDot color={c} />{c[0].toUpperCase() + c.slice(1)}</SelectItem>)}</SelectContent>
              </Select>
            </Labelled>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onClose()}>Cancel</Button>
            <Button type="submit" disabled={!name.trim() || busy}>{busy && <Spinner />}{category ? "Save" : "Create category"}</Button>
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
  return (
    <Command shouldFilter={false}>
      <CommandInput autoFocus={autoFocus} value={find} maxLength={40} onValueChange={setFind} placeholder={categories.length ? "Find or make a category" : "Name your first category"} aria-label="Find or make a category" />
      <CommandList>
        {!categories.length && !typed && <CommandEmpty>You have no categories yet.</CommandEmpty>}
        <CommandGroup>
          {shown.map((c) => {
            const state = on(c.id);
            return (
              <CommandItem key={c.id} value={c.id} data-checked={state === true} aria-checked={state === "some" ? "mixed" : state} onSelect={() => onToggle(c, state !== true)}>
                <CategoryDot color={c.color} />{c.name}{state === "some" && <CommandShortcut>Some</CommandShortcut>}
              </CommandItem>
            );
          })}
          {typed && !exact && <CommandItem value="create" disabled={create.isPending} onSelect={() => void make()}>{create.isPending ? <Spinner /> : <RiAddLine />}Create “{typed}”</CommandItem>}
        </CommandGroup>
      </CommandList>
    </Command>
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
      <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
        {chosen.map((c) => <CategoryChip key={c.id} category={c} onRemove={() => set(c.id, false)} />)}
        <PopoverTrigger asChild><Button type="button" variant="outline">{chosen.length ? (one ? "Change" : "Add another") : "Choose a category"}</Button></PopoverTrigger>
      </div>
      <PopoverContent align="start">
        <CategoryList autoFocus on={(id) => value.includes(id)} onToggle={(c, to) => set(c.id, to)} onCreated={(c) => set(c.id, true)} />
      </PopoverContent>
    </Popover>
  );
}
