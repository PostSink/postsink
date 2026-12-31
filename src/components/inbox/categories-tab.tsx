import { useState } from "react";
import { Link } from "react-router-dom";
import { RiAddLine, RiDeleteBinLine, RiMoreLine, RiPencilLine } from "@remixicon/react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { TableCell, TableRow } from "@/components/ui/table";
import { FieldDescription } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CategoryDialog, CategoryDot } from "@/components/category";
import { Section } from "@/components/inbox/connect-tab";
import { Panel, PanelTable, Row } from "@/components/settings-panel";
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
    <div className="flex flex-col gap-4">
      <Section title="Categories" action={<Button onClick={() => setForm("new")}><RiAddLine />New category</Button>}>
        Labels for your posts. A post can have several, or none.{limit != null && ` ${categories.length} of ${limit} used on your plan.`}
      </Section>
      <Panel>
        {!categories.length
          ? <Row><FieldDescription>No categories yet.</FieldDescription></Row>
          : (
            <PanelTable head={["Category", "Unread", "Filled by", ""]}>
              {categories.map((c) => {
                const by = rulesFilling(rules, c.id);
                return (
                  <TableRow key={c.id}>
                    <TableCell><Button asChild variant="link"><Link to={pathFor("messages", c.id)}><CategoryDot color={c.color} />{c.name}</Link></Button></TableCell>
                    <TableCell>{countLabel(c.unread)}</TableCell>
                    <TableCell>{by.length ? by.map((r) => r.name + (r.enabled ? "" : " (off)")).join(", ") : "By hand"}</TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`More for ${c.name}`}><RiMoreLine /></Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setForm(c)}><RiPencilLine />Edit</DropdownMenuItem>
                          <DropdownMenuItem variant="destructive" onSelect={() => setGone(c)}><RiDeleteBinLine />Delete</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </PanelTable>
          )}
      </Panel>
      <p className="text-sm text-muted-foreground">Deleting a category only removes the label. Its posts stay in All Posts.</p>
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
