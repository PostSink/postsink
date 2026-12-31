// How to connect a source: the snippet, or what to fill in at the service, for the inbox's one address.

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CodeBlock, CopyButton } from "@/components/copy-button";
import { useBox, useInstance } from "@/lib/api";
import { sizeText } from "@/lib/limits";
import { inboxAddress } from "@shared/types";
import type { SourceType } from "@shared/sources";

/** The inbox's one address, or "" until it is known. */
export function useAddress(): string {
  const inbox = useBox().data?.inbox;
  const instance = useInstance().data?.instance;
  return inbox ? `${instance?.post_base ?? `${instance?.base_url ?? location.origin}/inbox`}/${inboxAddress(inbox)}` : "";
}

/** The address to POST to, with a copy button. */
export function Endpoint({ url }: { url: string }) {
  return (
    <InputGroup>
      <InputGroupAddon>POST</InputGroupAddon>
      <InputGroupInput readOnly aria-label="Address" value={url} onFocus={(e) => e.target.select()} />
      <InputGroupAddon align="inline-end"><CopyButton value={url} label="address" /></InputGroupAddon>
    </InputGroup>
  );
}

const Steps = ({ children }: { children: React.ReactNode }) => <ol className="list-decimal pl-4 break-words">{children}</ol>;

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
        <TabsList><TabsTrigger value="html">HTML form</TabsTrigger><TabsTrigger value="fetch">fetch()</TabsTrigger></TabsList>
        <TabsContent value="html"><CodeBlock title="html" code={html} /></TabsContent>
        <TabsContent value="fetch"><CodeBlock title="javascript" code={js} /></TabsContent>
      </Tabs>
    );
  }
  if (type === "key") {
    const key = value ?? "YOUR_KEY";
    return (
      <Tabs defaultValue="curl">
        <TabsList><TabsTrigger value="curl">curl</TabsTrigger><TabsTrigger value="node">Node</TabsTrigger><TabsTrigger value="python">Python</TabsTrigger></TabsList>
        <TabsContent value="curl"><CodeBlock title="shell" code={`curl -X POST '${url}' \\\n  -H 'Authorization: Bearer ${key}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"title":"Nightly report","status":"ok"}'`} /></TabsContent>
        <TabsContent value="node"><CodeBlock title="javascript" code={`await fetch("${url}", {\n  method: "POST",\n  headers: {\n    Authorization: \`Bearer \${process.env.POSTSINK_KEY}\`,\n    "Content-Type": "application/json",\n  },\n  body: JSON.stringify({ title: "Nightly report", status: "ok" }),\n});`} /></TabsContent>
        <TabsContent value="python"><CodeBlock title="python" code={`import os, requests\n\nrequests.post(\n    "${url}",\n    headers={"Authorization": f"Bearer {os.environ['POSTSINK_KEY']}"},\n    json={"title": "Nightly report", "status": "ok"},\n    timeout=10,\n).raise_for_status()`} /></TabsContent>
      </Tabs>
    );
  }
  const title = type === "github" ? "In GitHub" : type === "stripe" ? "In Stripe" : "In the service";
  return (
    <Alert>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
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
      {type !== "url" && <p>Signed posts up to {sizeText(maxSigned)} are taken.{type === "stripe" || type === "standard" ? " Ones more than 5 minutes old are refused." : ""}</p>}
      </AlertDescription>
    </Alert>
  );
}
