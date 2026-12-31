import type { SVGProps } from "react";
import { cn } from "@/lib/utils";

/** The PostSink envelope from the media kit: a plain outline, drawn in the current colour. Sit it on a post-orange square for the logo. */
export function BrandMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden="true" {...props}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </svg>
  );
}

/** The logo: the envelope on a post-orange square. */
export function BrandLogo({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("grid size-6 shrink-0 place-items-center rounded-[25%] bg-primary text-primary-foreground", className)}>
      <BrandMark className="size-3.5" strokeWidth={2.2} />
    </span>
  );
}
