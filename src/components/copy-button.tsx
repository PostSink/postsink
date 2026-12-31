import { useState } from "react";
import { RiCheckLine, RiFileCopyLine } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader } from "@/components/ui/card";

/** `label` names what is copied. With `size="sm"` the button also says "Copy". */
export function CopyButton({ value, label, size = "icon-sm" }: { value: string; label?: string; size?: "icon-sm" | "sm" }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button" variant="ghost" size={size} aria-label={`Copy ${label ?? "value"}`}
      onClick={async () => { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); }}
    >
      {done ? <RiCheckLine /> : <RiFileCopyLine />}{size === "sm" ? (done ? "Copied" : "Copy") : null}
    </Button>
  );
}

export function CodeBlock({ code, title }: { code: string; title?: string }) {
  return (
    <Card size="sm">
      <CardHeader><CardDescription>{title ?? "code"}</CardDescription><CardAction><CopyButton value={code} label="code" /></CardAction></CardHeader>
      <CardContent><pre className="overflow-x-auto font-mono text-xs"><code>{code}</code></pre></CardContent>
    </Card>
  );
}
