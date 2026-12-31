import { useEffect, useRef, type ReactNode } from "react";
import { RiCheckLine, RiCloseLine, RiLockLine } from "@remixicon/react";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { cn } from "@/lib/utils";

export interface OnboardingStep { id: string; title: string; hint: string }

interface ShellProps {
  /** Flow name shown on the left rail. */
  title: string;
  /** One line under the title. */
  tagline: string;
  steps: readonly OnboardingStep[];
  /** Index of the current step. Pass steps.length when everything is done. */
  current: number;
  /** Top-right link, e.g. "Skip for now" or "Close". */
  exit?: { label: string; onClick: () => void };
  /** Small reassurance at the bottom of the rail. */
  note?: string;
  /** Pinned bar at the bottom of the page (Back / Continue). */
  footer?: ReactNode;
  /** Wider content column, for pages with code. */
  wide?: boolean;
  /** Changes when the page changes (replays the slide-in). Defaults to `current`. Keep it constant while one page updates in place. */
  pageKey?: string | number;
  children: ReactNode;
}

/**
 * Full-screen, one-step-per-page layout used by both onboardings. Pages slide in from the direction you're
 * travelling; all motion switches off under prefers-reduced-motion (see index.css).
 */
export function OnboardingShell({ title, tagline, steps, current, exit, note, footer, wide, pageKey, children }: ShellProps) {
  const previous = useRef(current);
  const direction = current >= previous.current ? "forward" : "back";
  useEffect(() => { previous.current = current; }, [current]);
  const shown = Math.min(current, steps.length - 1);
  const progress = Math.max(6, Math.round((Math.min(current, steps.length) / steps.length) * 100));

  return (
    <div className="grid h-svh grid-cols-1 bg-background md:grid-cols-[380px_1fr]">
      {/* Left rail (desktop) */}
      <aside className="relative hidden flex-col justify-between overflow-hidden border-r bg-sidebar p-10 md:flex">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_60%_at_0%_0%,color-mix(in_oklab,var(--primary)_16%,transparent),transparent_70%)]" />
        <div className="relative space-y-10">
          <Brand />
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
            <p className="text-sm text-muted-foreground">{tagline}</p>
          </div>
          <Rail steps={steps} current={current} />
        </div>
        {note && (
          <p className="relative flex items-start gap-2 text-xs text-muted-foreground"><RiLockLine className="mt-0.5 size-3.5 shrink-0" />{note}</p>
        )}
      </aside>

      {/* Main */}
      <div className="flex min-h-0 flex-col">
        <header className="flex items-center justify-between gap-3 px-6 py-4 md:justify-end md:px-10">
          <div className="flex items-center gap-2 md:hidden"><Brand compact /></div>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            {exit && (
              <button type="button" onClick={exit.onClick} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
                {exit.label}<RiCloseLine className="size-3.5" />
              </button>
            )}
          </div>
        </header>

        {/* Progress (mobile shows step count, desktop shows the bar only) */}
        <div className="px-6 md:px-10">
          <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground md:hidden">
            <span>Step {shown + 1} of {steps.length}</span><span>{steps[shown]?.title}</span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={Math.min(current, steps.length)}>
            <div className="h-full rounded-full bg-primary transition-[width] duration-500 ease-out motion-reduce:transition-none" style={{ width: `${progress}%` }} />
          </div>
        </div>

        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className={cn("mx-auto w-full px-6 py-10 md:py-16", wide ? "max-w-3xl" : "max-w-2xl")}>
            <div
              key={pageKey ?? current}
              className={cn(
                "animate-in fade-in-0 duration-300 ease-out",
                direction === "forward" ? "slide-in-from-right-6" : "slide-in-from-left-6",
              )}
            >
              {children}
            </div>
          </div>
        </main>

        {footer && (
          <footer className="border-t bg-background/80 px-6 py-4 backdrop-blur md:px-10">
            <div className={cn("mx-auto flex w-full items-center justify-between gap-3", wide ? "max-w-3xl" : "max-w-2xl")}>{footer}</div>
          </footer>
        )}
      </div>
    </div>
  );
}

function Brand({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex size-9 items-center justify-center rounded-[25%] bg-primary text-primary-foreground shadow-sm"><BrandMark className="size-5" /></div>
      {!compact && <span className="font-semibold">PostSink</span>}
    </div>
  );
}

function Rail({ steps, current }: { steps: readonly OnboardingStep[]; current: number }) {
  return (
    <ol className="space-y-0">
      {steps.map((s, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={s.id} className="relative flex gap-4 pb-8 last:pb-0" aria-current={active ? "step" : undefined}>
            {i < steps.length - 1 && (
              <span aria-hidden className="absolute left-[17px] top-10 h-[calc(100%-2.5rem)] w-px bg-border">
                <span className={cn("absolute inset-0 origin-top bg-primary transition-transform duration-500 ease-out motion-reduce:transition-none", done ? "scale-y-100" : "scale-y-0")} />
              </span>
            )}
            <span
              className={cn(
                "relative z-10 flex size-9 shrink-0 items-center justify-center rounded-full border text-sm font-medium transition-all duration-300 motion-reduce:transition-none",
                done && "border-primary bg-primary text-primary-foreground",
                active && "border-primary bg-background text-primary ring-4 ring-primary/15",
                !done && !active && "bg-background text-muted-foreground",
              )}
            >
              {done ? <RiCheckLine key="tick" className="size-4 animate-in zoom-in-50 duration-300" /> : i + 1}
            </span>
            <span className="min-w-0 pt-0.5">
              <span className={cn("block text-sm font-medium transition-colors", !done && !active && "text-muted-foreground")}>{s.title}</span>
              <span className="block text-xs text-muted-foreground">{s.hint}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Big page heading used at the top of each onboarding page. */
export function PageHeading({ title, subtitle, icon }: { title: ReactNode; subtitle?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="mb-8 space-y-3">
      {icon && <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">{icon}</div>}
      <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">{title}</h2>
      {subtitle && <p className="text-base text-muted-foreground md:text-lg">{subtitle}</p>}
    </div>
  );
}
