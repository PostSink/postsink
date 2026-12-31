// How to connect a source: the snippet, or what to fill in at the service, for the inbox's one address.

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CodeBlock, CopyButton } from "@/components/copy-button";
import { useBox, useInstance } from "@/lib/api";
import { sizeText } from "@/lib/limits";
import { cn } from "@/lib/utils";
import { inboxAddress } from "@shared/types";
import type { SourceType } from "@shared/sources";

/** The inbox's one address, or "" until it is known. */
export function useAddress(): string {
  const inbox = useBox().data?.inbox;
  const instance = useInstance().data?.instance;
  return inbox ? `${instance?.post_base ?? `${instance?.base_url ?? location.origin}/inbox`}/${inboxAddress(inbox)}` : "";
}

/** The address to POST to, with a copy button. */
export function Endpoint({ url, className }: { url: string; className?: string }) {
  return (
    <div className={cn("flex min-h-11 items-center gap-3 rounded-[10px] border bg-card py-1.5 pr-2 pl-3.5", className)}>
      <span className="font-mono text-xs font-medium text-primary">POST</span>
      <code className="min-w-0 flex-1 font-mono text-xs break-all">{url}</code>
      <CopyButton value={url} label="address" size="sm" />
    </div>
  );
}

const Steps = ({ children }: { children: React.ReactNode }) => <ol className="list-decimal space-y-1 pl-4.5 text-pretty text-muted-foreground marker:text-muted-foreground [&_b]:font-medium [&_b]:text-foreground [&_code]:text-xs [&_code]:break-all [&_code]:text-foreground">{children}</ol>;

/** `value`: the key, or the address with its key, while it can still be shown. */
export function SourceGuide({ type, turnstile, value }: { type: SourceType; turnstile?: boolean; value?: string | null }) {
  const url = useAddress();
  const maxSigned = useInstance().data?.instance.storage.max_signed_bytes ?? 512 * 1024;
  if (type === "website") {
    const html = `<form action="${url}" method="POST">\n  <input name="name" placeholder="Your name" required>\n  <input name="email" type="email" placeholder="Email" required>\n  <textarea name="message" required></textarea>\n\n  <!-- spam trap: leave empty -->\n  <input name="website" tabindex="-1" autocomplete="off" aria-hidden="true"\n         style="position:absolute;left:-9999px">\n${turnstile ? `\n  <div class="cf-turnstile" data-sitekey="YOUR_SITE_KEY"></div>\n  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>\n` : ""}\n  <button>Send</button>\n</form>`;
    const js = `const form = document.querySelector("form");
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const res = await fetch("${url}", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.fromEntries(new FormData(form))),
  });
  const data = await res.json();
  if (data.ok) form.reset();
  alert(data.ok ? "Thanks! Your message was sent." : data.error.message);
});`;
    return (
      <Tabs defaultValue="html">
        <TabsList className="max-md:h-10!"><TabsTrigger value="html">HTML form</TabsTrigger><TabsTrigger value="fetch">fetch()</TabsTrigger></TabsList>
        <TabsContent value="html"><CodeBlock title="html" code={html} /></TabsContent>
        <TabsContent value="fetch"><CodeBlock title="javascript" code={js} /></TabsContent>
      </Tabs>
    );
  }
  if (type === "key") {
    const key = value ?? "YOUR_KEY";
    return (
      <Tabs defaultValue="curl">
        <TabsList className="max-md:h-10!"><TabsTrigger value="curl">curl</TabsTrigger><TabsTrigger value="node">Node</TabsTrigger><TabsTrigger value="python">Python</TabsTrigger></TabsList>
        <TabsContent value="curl"><CodeBlock title="shell" code={`curl -X POST '${url}' \\\n  -H 'Authorization: Bearer ${key}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"title":"Nightly report","status":"ok"}'`} /></TabsContent>
        <TabsContent value="node"><CodeBlock title="javascript" code={`await fetch("${url}", {\n  method: "POST",\n  headers: {\n    Authorization: \`Bearer \${process.env.POSTSINK_KEY}\`,\n    "Content-Type": "application/json",\n  },\n  body: JSON.stringify({ title: "Nightly report", status: "ok" }),\n});`} /></TabsContent>
        <TabsContent value="python"><CodeBlock title="python" code={`import os, requests\n\nrequests.post(\n    "${url}",\n    headers={"Authorization": f"Bearer {os.environ['POSTSINK_KEY']}"},\n    json={"title": "Nightly report", "status": "ok"},\n    timeout=10,\n).raise_for_status()`} /></TabsContent>
      </Tabs>
    );
  }
  const title = type === "github" ? "In GitHub" : type === "stripe" ? "In Stripe" : "In the service";
  return (
    <div className="space-y-2 rounded-[10px] bg-muted p-3.5">
      <h4 className="font-medium">{title}</h4>
      {type === "github" && <Steps>
        <li>Open the repository, then <b>Settings</b>, <b>Webhooks</b>, <b>Add webhook</b>.</li>
        <li>Payload URL: <code>{url}</code></li>
        <li>Content type: <b>application/json</b></li>
        <li>Secret: the signing secret from here.</li>
      </Steps>}
      {type === "stripe" && <Steps>
        <li>Open <b>Developers</b>, <b>Webhooks</b>, and add an endpoint.</li>
        <li>Endpoint URL: <code>{url}</code></li>
        <li>Copy its signing secret and paste it here.</li>
      </Steps>}
      {type === "standard" && <Steps>
        <li>Add a webhook with the address <code>{url}</code></li>
        <li>Give both sides the same signing secret.</li>
        <li>Each post carries <code>webhook-id</code>, <code>webhook-timestamp</code> and <code>webhook-signature</code>. Services on Standard Webhooks or Svix, such as Resend, do this themselves.</li>
      </Steps>}
      {type === "hmac_sha256" && <Steps>
        <li>Add a webhook with the address <code>{url}</code></li>
        <li>Give both sides the same signing secret.</li>
        <li>Each post carries the hex HMAC-SHA256 of its body in <code>X-Razorpay-Signature</code>, <code>X-Signature-256</code>, <code>X-Signature</code> or <code>X-Webhook-Signature</code>.</li>
      </Steps>}
      {type === "url" && <Steps>
        <li>Paste the whole address, key included, where the service asks for a webhook URL{value ? <>: <code>{value}</code></> : "."}</li>
        <li>Choose JSON if it asks.</li>
      </Steps>}
      {type !== "url" && <p className="text-xs text-muted-foreground">Signed posts up to {sizeText(maxSigned)} are taken.{type === "stripe" || type === "standard" ? " Ones more than 5 minutes old are refused." : ""}</p>}
    </div>
  );
}
