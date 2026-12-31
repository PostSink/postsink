import { ConfigureProvider } from "@/components/configure-provider";
import { SenderSection, type Draft } from "@/components/inbox-form";
import { Choices } from "@/components/settings-panel";
import { useInstance } from "@/lib/api";
import { FieldGroup } from "@/components/ui/field";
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
    <FieldGroup>
      <Choices label="Send with" value={provider} onChange={(p) => set({ forward_provider: p, sender_domain: "" })} options={(["cloudflare", "resend"] as const).map((p) => ({
        value: p, title: providerName(p), text: (p === "resend" ? data.instance.resend.configured : data.instance.cloudflare.configured) ? (p === "cloudflare" ? "Ready" : "Connected") : p === "cloudflare" ? "No domain yet" : "Not connected",
      }))} />
      {!connected ? <ConfigureProvider provider={provider} /> : <SenderSection d={d} set={set} />}
    </FieldGroup>
  );
}
