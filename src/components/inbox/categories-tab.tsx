import { useState } from "react";
import { Link } from "react-router-dom";
import { MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CategoryDialog, CategoryDot } from "@/components/category";
import { Section } from "@/components/inbox/connect-tab";
import { Panel, PanelTable, Row, settingsButton } from "@/components/settings-panel";
import { api, countLabel, MAIL_KEYS, useApiMutation, useInstance } from "@/lib/api";
import { rulesFilling } from "@/lib/categories";
import { pathFor } from "@/lib/scope";
import type { Rule } from "@shared/rules";
import type { Category } from "@shared/sources";
import type { Inbox } from "@shared/types";

export function CategoriesTab({ inbox, categories, rules }: { inbox: Inbox; categories: Category[]; rules: Rule[] }) {
  /** "new", or the category being edited. */
  const [form, setForm] = useState<Category | "new" | null>(null);
  const [gone, setGone] = useState<Category | null>(null);
  const limit = useInstance().data?.instance.usage?.inboxes_limit;
  const remove = useApiMutation((id: string) => api(`/inboxes/${inbox.id}/categories/${id}`, { method: "DELETE" }), [...MAIL_KEYS, ["rules"], ["instance"]]);
  return (
    <div className="space-y-2.5">
      <Section title="Categories" action={<Button className={settingsButton} onClick={() => setForm("new")}><Plus />New category</Button>}>
        Labels for your posts. A post can have several, or none.{limit != null && ` ${categories.length} of ${limit} used on your plan.`}
      </Section>
      <Panel>
        {!categories.length
          ? <Row className="justify-center py-8 text-muted-foreground">No categories yet.</Row>
          : (
            <PanelTable head={[["Category", "34%"], ["Unread", "14%"], ["Filled by", "44%"], ["", "8%"]]} className="table-fixed">
              {categories.map((c) => {
                const by = rulesFilling(rules, c.id);
                return (
                  <tr key={c.id}>
                    <th scope="row" className="font-medium"><Link to={pathFor("messages", c.id)} className="inline-flex max-w-full items-center gap-2.5 outline-none hover:underline focus-visible:underline"><CategoryDot color={c.color} /><span className="truncate">{c.name}</span></Link></th>
                    <td data-label="Unread">{countLabel(c.unread)}</td>
                    <td data-label="Filled by" className="truncate text-muted-foreground">{by.length ? by.map((r) => r.name + (r.enabled ? "" : " (off)")).join(", ") : "By hand"}</td>
                    <td className="text-right max-sm:col-span-full">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="max-sm:h-10 max-sm:w-full max-sm:border-border" aria-label={`More for ${c.name}`}><MoreHorizontal className="max-sm:hidden" /><span className="sm:hidden">Edit or delete</span></Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-40">
                          <DropdownMenuItem onSelect={() => setForm(c)}><Pencil />Edit</DropdownMenuItem>
                          <DropdownMenuItem variant="destructive" onSelect={() => setGone(c)}><Trash2 />Delete</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                );
              })}
            </PanelTable>
          )}
      </Panel>
      <p className="text-xs text-muted-foreground">Deleting a category only removes the label. Its posts stay in All Posts.</p>
      <CategoryDialog open={!!form} category={form && form !== "new" ? form : undefined} onClose={() => setForm(null)} />
      <AlertDialog open={!!gone} onOpenChange={(o) => !o && setGone(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete {gone?.name}?</AlertDialogTitle><AlertDialogDescription>Its posts stay in All Posts, without this label. Rules that only filed posts here are switched off.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={async () => { const c = gone!; setGone(null); try { await remove.mutateAsync(c.id); toast.success(`${c.name} deleted`); } catch (e) { toast.error((e as Error).message); } }}>Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
