import type { ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

/** The buttons that finish a drawer: at its right edge, or sharing the width of a phone. */
export const drawerActions = "flex gap-2 max-sm:grid max-sm:flex-1 max-sm:auto-cols-fr max-sm:grid-flow-col";

/** A panel that slides in from the right: a title, what can be filled in, and the buttons that finish it. */
export function Drawer({ open, onClose, title, about, children, footer }: { open: boolean; onClose: () => void; title: string; about?: string; children: ReactNode; footer: ReactNode }) {
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[480px]">
        <div className="flex min-h-14 shrink-0 flex-col justify-center border-b py-2 pr-14 pl-5 max-sm:pl-4">
          <SheetTitle className="text-sm font-semibold">{title}</SheetTitle>
          <SheetDescription className={about ? "text-xs text-muted-foreground" : "sr-only"}>{about ?? title}</SheetDescription>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5 max-sm:px-4">{children}</div>
        <div className="flex shrink-0 items-center justify-between gap-2 border-t px-5 py-3 max-sm:px-4">{footer}</div>
      </SheetContent>
    </Sheet>
  );
}
