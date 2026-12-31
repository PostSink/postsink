import type { ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";

/** A sheet from the right: a title, what can be filled in, and the buttons that finish it, the main one first. */
export function Drawer({ open, onClose, title, about, children, footer }: { open: boolean; onClose: () => void; title: string; about?: string; children: ReactNode; footer: ReactNode }) {
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent {...(about ? {} : { "aria-describedby": undefined })}>
        <SheetHeader><SheetTitle>{title}</SheetTitle>{about && <SheetDescription>{about}</SheetDescription>}</SheetHeader>
        <div className="grid flex-1 auto-rows-min grid-cols-1 gap-6 overflow-y-auto px-4">{children}</div>
        <SheetFooter>{footer}</SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
