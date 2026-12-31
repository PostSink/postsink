import type { ReactNode } from "react";

export function PageHeader({ title, badge, description, actions }: { title: ReactNode; badge?: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <div className="flex items-center gap-2"><h1 className="font-heading text-base font-medium">{title}</h1>{badge}</div>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </div>
  );
}
