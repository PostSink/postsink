import { useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CopyButton } from "@/components/copy-button";
import { api, MAIL_KEYS, useApiMutation, useInstance } from "@/lib/api";
import { sizeText } from "@/lib/limits";
import type { Inbox, SigningScheme } from "@shared/types";

type Scheme = Exclude<SigningScheme, "">;
const SCHEMES: { value: Scheme; title: string }[] = [
  { value: "github", title: "GitHub" },
  { value: "standard", title: "Standard Webhooks (Svix, Resend and others)" },
  { value: "stripe", title: "Stripe" },
  { value: "hmac_sha256", title: "Razorpay, or any HMAC-SHA256 of the body" },
  { value: "shopify", title: "Shopify" },
];

/**
 * For services that sign their requests instead of sending a key. The scheme is chosen here, not by the sender. The secret
 * is stored encrypted and shown only when it is generated (`secret` is held by the page, so switching views doesn't lose it).
 */
export function SigningSetup({ inbox, url, secret, onSecret }: { inbox: Inbox; url: string; secret: string | null; onSecret: (s: string | null) => void }) {
  const [scheme, setScheme] = useState<Scheme>("github");
  const [pasted, setPasted] = useState("");
  // What this instance or account takes signed (worker/bodies.ts): 512 KB in a row, half that with accounts, more with R2.
  const signedMax = useInstance().data?.instance.storage.max_signed_bytes ?? 512 * 1024;
  const refresh = [["inbox", inbox.id], ...MAIL_KEYS];
  const save = useApiMutation((v: { scheme: string; secret?: string }) => api<{ secret?: string }>(`/inboxes/${inbox.id}/signing`, { method: "PUT", body: v }), refresh);
  const off = useApiMutation(() => api(`/inboxes/${inbox.id}/signing`, { method: "DELETE" }), refresh);
  const active = inbox.signing_configured ? inbox.signing_scheme : "";

  const turnOn = async (s: Scheme, own?: string) => {
    try {
      const r = await save.mutateAsync({ scheme: s, secret: own || undefined });
      onSecret(r.secret ?? null);
      setPasted("");
      toast.success(r.secret ? "Signing secret created" : "Signing secret saved");
    } catch (e) { toast.error((e as Error).message); }
  };

  if (!active) {
    return (
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void turnOn(scheme, pasted.trim()); }}>
        <p className="text-sm text-muted-foreground">The service and this inbox share a secret. The service uses it to sign each request, so no key is ever sent. This is what GitHub's <b>Secret</b> field is for.</p>
        <Field>
          <FieldLabel htmlFor="signing-scheme">Which service?</FieldLabel>
          <Select value={scheme} onValueChange={(v) => setScheme(v as Scheme)}>
            <SelectTrigger id="signing-scheme" className="max-w-sm"><SelectValue /></SelectTrigger>
            <SelectContent>{SCHEMES.map((s) => <SelectItem key={s.value} value={s.value}>{s.title}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        {scheme !== "github" && (
          <Field>
            <FieldLabel htmlFor="signing-secret">Secret from the service {(scheme !== "stripe" && scheme !== "shopify") && <span className="text-muted-foreground">(optional)</span>}</FieldLabel>
            <Input id="signing-secret" className="max-w-sm font-mono text-xs" autoComplete="off" spellCheck={false} placeholder={scheme === "shopify" ? "Shopify app client secret" : scheme === "hmac_sha256" ? "" : "whsec_…"} value={pasted} onChange={(e) => setPasted(e.target.value)} />
            <FieldDescription>{scheme === "stripe" ? <>In Stripe: add an endpoint with <code className="break-all">{url}</code>, then copy its signing secret.</> : scheme === "shopify" ? "In your Shopify app settings, copy the app client secret." : "Leave empty to create one here."}</FieldDescription>
          </Field>
        )}
        <Button type="submit" size="sm" disabled={save.isPending || ((scheme === "stripe" || scheme === "shopify") && !pasted.trim())}>{save.isPending && <Loader2 className="animate-spin" />} Turn on signed webhooks</Button>
      </form>
    );
  }

  return (
    <div className="space-y-4 text-sm">
      <Badge variant="secondary" className="gap-1"><ShieldCheck className="size-3" />On for {SCHEMES.find((s) => s.value === active)?.title}</Badge>
      {secret && (
        <Alert className="border-amber-500/40 bg-amber-500/5"><ShieldCheck /><AlertTitle>Signing secret: copy it now, it won't be shown again</AlertTitle>
          <AlertDescription>
            <div className="mt-1 flex items-center gap-2 rounded-md border bg-background px-3 py-2 font-mono text-sm"><span className="min-w-0 flex-1 break-all">{secret}</span><CopyButton value={secret} label="secret" /></div>
          </AlertDescription></Alert>
      )}
      {active === "github" ? (
        <div className="space-y-1.5">
          <div className="font-medium">In GitHub: your repository → Settings → Webhooks → Add webhook</div>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li><b>Payload URL:</b> <code className="break-all text-foreground">{url}</code></li>
            <li><b>Content type:</b> application/json</li>
            <li><b>Secret:</b> the signing secret from here (not a send key)</li>
            <li>Pick the events you want, then save.</li>
          </ol>
        </div>
      ) : active === "stripe" ? (
        <p className="text-muted-foreground">In Stripe, the endpoint URL is <code className="break-all text-foreground">{url}</code>. Requests more than 5 minutes old are refused.</p>
      ) : active === "shopify" ? <p className="text-muted-foreground">Shopify signs the raw request body with HMAC-SHA256 and Base64. It sends the signature in <code className="text-foreground">X-Shopify-Hmac-SHA256</code> and the event topic in <code className="text-foreground">X-Shopify-Topic</code>. Shopify does not include a signed timestamp, so captured requests could be replayed.</p> : active === "hmac_sha256" ? (
        <div className="space-y-1.5">
          <div className="font-medium">What the sender must send</div>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>POST to <code className="break-all text-foreground">{url}</code></li>
            <li>The hex HMAC-SHA256 of the raw body in <code className="text-foreground">X-Razorpay-Signature</code>, <code className="text-foreground">X-Signature-256</code>, <code className="text-foreground">X-Signature</code> or <code className="text-foreground">X-Webhook-Signature</code></li>
            <li>In Razorpay: Settings → Webhooks, with this URL and the same secret.</li>
          </ul>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="font-medium">What the sender must send</div>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>POST to <code className="break-all text-foreground">{url}</code></li>
            <li>Headers <code className="text-foreground">webhook-id</code>, <code className="text-foreground">webhook-timestamp</code> (unix seconds) and <code className="text-foreground">webhook-signature</code> (<code className="text-foreground">v1,&lt;base64&gt;</code>)</li>
            <li>Requests more than 5 minutes old are refused.</li>
          </ul>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Signed payloads up to {sizeText(signedMax)} are accepted, whatever the length and link limits say, and kept exactly as sent.{(active === "github" || active === "hmac_sha256" || active === "shopify") && " This signature has no timestamp, so someone who captured a request could send it again."}</p>
      <div className="flex flex-wrap gap-2">
        {active !== "stripe" && active !== "shopify" && <Button variant="outline" size="sm" disabled={save.isPending} onClick={() => void turnOn(active)}>{save.isPending && <Loader2 className="animate-spin" />} Create a new secret</Button>}
        <Button variant="ghost" size="sm" disabled={off.isPending} onClick={async () => { try { await off.mutateAsync(undefined as never); onSecret(null); toast.success("Signed webhooks turned off"); } catch (e) { toast.error((e as Error).message); } }}>Turn off</Button>
      </div>
    </div>
  );
}
