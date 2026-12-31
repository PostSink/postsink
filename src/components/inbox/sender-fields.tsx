import { ConfigureProvider } from "@/components/configure-provider";
import { SenderSection, type Draft } from "@/components/inbox-form";
import { choiceTile } from "@/components/settings-panel";
import { useInstance } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { ForwardProvider } from "@shared/types";

export const providerName = (p: ForwardProvider) => (p === "resend" ? "Resend" : "Cloudflare Worker");

/** Is the chosen provider ready? Cloudflare needs a domain to send from, Resend its API key. */
export function useConnected(provider: ForwardProvider): boolean {
  const { data } = useInstance();
  if (!data) return false;
  return provider === "resend" ? data.instance.resend.configured : data.instance.cloudflare.configured;
}

/** Who sends the email relay's messages, and from which address. */
export function SenderFields({ d, set }: { d: Draft; set: (patch: Partial<Draft>) => void }) {
  const provider = d.forward_provider;
  const connected = useConnected(provider);
  const { data } = useInstance();
  if (!data) return null;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-2.5 sm:grid-cols-2" role="group" aria-label="Send with">
        {(["cloudflare", "resend"] as const).map((p) => (
          <button key={p} type="button" aria-pressed={provider === p} onClick={() => set({ forward_provider: p, sender_domain: "" })} className={cn(choiceTile(provider === p), "px-3 py-2")}>
            <span className="block font-medium">{providerName(p)}</span>
            <span className="text-xs text-muted-foreground">{(p === "resend" ? data.instance.resend.configured : data.instance.cloudflare.configured) ? (p === "cloudflare" ? "Ready" : "Connected") : p === "cloudflare" ? "No domain yet" : "Not connected"}</span>
          </button>
        ))}
      </div>
      {!connected ? <ConfigureProvider provider={provider} /> : <SenderSection d={d} set={set} />}
    </div>
  );
}
