// Rows of facts, as shadcn has them: its Table where there is room for the columns, and on a phone its Item, where each
// column is a line of its own, so that nothing has to be scrolled sideways to be seen.

import type { ReactNode } from "react";
import { Item, ItemActions, ItemContent, ItemFooter, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useIsMobile } from "@/hooks/use-mobile";

export interface DataRow {
  key: string;
  /** The first column. */
  title: ReactNode;
  /** The title on a phone, for one that is a button in the table: a button's text doesn't wrap. */
  short?: ReactNode;
  /** The other columns, in the order of `head`. */
  cells: ReactNode[];
  /** An icon button for the row: the last column, or beside the title on a phone. */
  action?: ReactNode;
}

/** A column's name and what is in it, on one line. */
function Fact({ name, children }: { name: string; children: ReactNode }) {
  return <ItemFooter><span className="shrink-0 text-muted-foreground">{name}</span><div className="min-w-0 text-right wrap-anywhere">{children}</div></ItemFooter>;
}

/** A table with a heading for each column. `empty` is said when there are no rows. */
export function DataList({ head, rows, empty }: { head: string[]; rows: DataRow[]; empty?: string }) {
  const phone = useIsMobile();
  if (phone) {
    if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
    return (
      <ItemGroup>
        {rows.map((r) => (
          <Item key={r.key} role="listitem" size="sm" variant="outline">
            <ItemContent><ItemTitle><div className="flex items-center gap-2 wrap-anywhere [&>svg]:size-4 [&>svg]:shrink-0">{r.short ?? r.title}</div></ItemTitle></ItemContent>
            {r.action && <ItemActions>{r.action}</ItemActions>}
            {r.cells.map((cell, i) => <Fact key={i} name={head[i + 1]}>{cell}</Fact>)}
          </Item>
        ))}
      </ItemGroup>
    );
  }
  return (
    <Table>
      <TableHeader><TableRow>{head.map((name, i) => <TableHead key={i}>{name}</TableHead>)}</TableRow></TableHeader>
      <TableBody>
        {!rows.length && empty && <TableRow><TableCell colSpan={head.length}>{empty}</TableCell></TableRow>}
        {rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell>{r.title}</TableCell>
            {r.cells.map((cell, i) => <TableCell key={i}>{cell}</TableCell>)}
            {r.action && <TableCell>{r.action}</TableCell>}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Names and values: a table of two columns, or one Item with a line for each on a phone. */
export function FactList({ label, facts }: { label: string; facts: [string, ReactNode][] }) {
  const phone = useIsMobile();
  if (phone) return <Item size="sm" variant="outline" role="group" aria-label={label}>{facts.map(([name, value]) => <Fact key={name} name={name}>{value}</Fact>)}</Item>;
  return <Table aria-label={label}><TableBody>{facts.map(([name, value]) => <TableRow key={name}><TableHead scope="row">{name}</TableHead><TableCell>{value}</TableCell></TableRow>)}</TableBody></Table>;
}
