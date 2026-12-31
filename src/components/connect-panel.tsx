import { useState } from "react";
import { Link } from "react-router-dom";
import { KeyRound, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { CopyButton } from "@/components/copy-button";
import { IntegrationGuide } from "@/components/integration-guide";
import { SigningSetup } from "@/components/signing-setup";
import { About, choiceTile, Panel, Row, settingsButton } from "@/components/settings-panel";
import { api, MAIL_KEYS, timeAgo, useApiMutation, useInstance } from "@/lib/api";
import { useUiExtension } from "@/lib/extension";
import { cn } from "@/lib/utils";
import { fullInboxUrl, inboxAddress, type ApiKey, type Inbox, type KeyScope } from "@shared/types";

/** Things shown once. The page holds them, so switching tabs or views doesn't lose one before it is copied. */
export interface Fresh { key: { value: string; scope: KeyScope } | null; secret: string | null }

type Method = "key" | "signed" | "url";
const METHODS: { value: Method; title: string; text: string }[] = [
  { value: "key", title: "My own code", text: "Can set a header" },
  { value: "signed", title: "GitHub or similar", text: "Asks for a webhook secret" },
  { value: "url", title: "Only a URL", text: "Nowhere to put a key" },
];
const KEY_NAMES: Record<KeyScope, string> = { send: "Send", hook: "URL", read: "Read" };

/**
 * The Connect tab. Website forms get their snippet. Otherwise one question, "what is sending?", picks
 * which of the three ways in to show; it only changes what is on screen, since all three work at the same time.
 */
export function ConnectPanel({ inbox, keys, baseUrl, postBase, fresh, setFresh }: {
  inbox: Inbox; keys: ApiKey[]; baseUrl: string; postBase: string; fresh: Fresh; setFresh: (p: Partial<Fresh>) => void;
}) {
  const url = `${postBase}/${inboxAddress(inbox)}`;
  const full = fullInboxUrl(postBase, inbox);
  const live = (scope: KeyScope) => keys.some((k) => k.scope === scope && !k.revoked_at);
  const [method, setMethod] = useState<Method>(() => (inbox.signing_configured ? "signed" : live("hook") ? "url" : "key"));
  const [revoke, setRevoke] = useState<string | null>(null);
  const signingRefused = useInstance().data?.instance.refused?.signing;
  const hasPlans = !!useUiExtension()?.Pricing;

  const refresh = [["inbox", inbox.id], ...MAIL_KEYS];
  const addKey = useApiMutation((v: { name: string; scope: KeyScope }) => api<{ api_key: string }>(`/inboxes/${inbox.id}/keys`, { method: "POST", body: v }), refresh);
  const delKey = useApiMutation((keyId: string) => api(`/inboxes/${inbox.id}/keys/${keyId}`, { method: "DELETE" }), refresh);
  const createKey = async (scope: KeyScope) => {
    try {
      const r = await addKey.mutateAsync({ name: `${KEY_NAMES[scope]} key ${keys.filter((k) => k.scope === scope).length + 1}`, scope });
      setFresh({ key: { value: r.api_key, scope } });
    } catch (e) { toast.error((e as Error).message); }
  };
  const newKey = (scope: KeyScope) => (
    <Button variant="outline" className={settingsButton} onClick={() => void createKey(scope)} disabled={addKey.isPending}>New {scope === "hook" ? "URL" : KEY_NAMES[scope].toLowerCase()} key</Button>
  );

  /** A key just made (shown once), then those there are. */
  const keyRows = (scope: KeyScope) => {
    const shown = fresh.key?.scope === scope ? fresh.key.value : null;
    const value = shown && scope === "hook" ? `${url}?key=${shown}` : shown;
    return (
      <>
        {value && (
          <Row className="block">
            <Alert className="border-amber-500/40 bg-amber-500/5"><KeyRound /><AlertTitle>{scope === "hook" ? "Your new address: copy it now" : `New ${KEY_NAMES[scope].toLowerCase()} key: copy it now`}, it won’t be shown again</AlertTitle>
              <AlertDescription>
                <div className="mt-1 flex items-center gap-2 rounded-md border bg-background px-3 py-2 font-mono text-sm"><span className="min-w-0 flex-1 break-all">{value}</span><CopyButton value={value} label={scope === "hook" ? "address" : "key"} /></div>
              </AlertDescription></Alert>
          </Row>
        )}
        {keys.filter((k) => k.scope === scope).map((k) => (
          <Row key={k.id} className={cn("py-3.5 max-sm:flex-nowrap", k.revoked_at && "opacity-50")}>
            <div className="min-w-0 flex-[1_1_16rem] max-sm:flex-1">
              <span className="font-semibold">{k.name}</span> <code className="text-[13px] text-muted-foreground">{k.prefix}…</code>
              <div className="text-[13px] text-muted-foreground">{k.revoked_at ? "Revoked" : `Last used ${timeAgo(k.last_used_at)}`}</div>
            </div>
            {!k.revoked_at && <Button variant="ghost" size="icon" className="size-11 text-muted-foreground" aria-label={`Revoke ${k.name}`} onClick={() => setRevoke(k.id)}><Trash2 /></Button>}
          </Row>
        ))}
      </>
    );
  };

  const browser = inbox.mode === "browser";
  return (
    <>
      <Panel>
        <Row>
          <About heading title={browser ? "Add it to your site" : "Send messages to this category"}>
            {browser
              ? <>Post your form here. No key needed: only your websites are allowed. <Link to="?tab=rules" replace className="font-medium text-foreground underline underline-offset-4">Change who can post</Link></>
              : "Pick what is sending. All three ways use these addresses."}
          </About>
        </Row>
        {[{ label: "Short", value: url }, ...(inbox.short ? [{ label: "Full", value: full }] : [])].map((a) => (
          <Row key={a.label} className="flex-nowrap gap-3 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-y-2.5">
            <span className="font-mono text-[13px] font-semibold text-primary">POST</span>
            {inbox.short && <span className="w-10 shrink-0 text-[13px] text-muted-foreground">{a.label}</span>}
            <code className="min-w-0 flex-1 font-mono text-[12.5px] break-all max-sm:col-span-2 max-sm:row-start-2 max-sm:rounded-[10px] max-sm:bg-muted max-sm:p-2.5">{a.value}</code>
            <CopyButton value={a.value} label={inbox.short ? `${a.label} URL` : "URL"} size="sm" />
          </Row>
        ))}
        {inbox.short && <Row><p className="text-[13px] text-muted-foreground">Both addresses reach this category the same way. Use whichever you like.</p></Row>}
        {browser && <Row className="block"><IntegrationGuide inbox={inbox} postBase={postBase} hideUrl /></Row>}
        {!browser && (
          <Row className="grid gap-2.5 max-sm:grid-cols-1 sm:grid-cols-3" role="group" aria-label="What is sending?">
            {METHODS.map((o) => (
              <button key={o.value} type="button" aria-pressed={method === o.value} onClick={() => setMethod(o.value)} className={cn(choiceTile(method === o.value), "h-full px-3.5 py-3")}>
                <span className="block font-semibold">{o.title}</span><span className="text-[13px] text-muted-foreground">{o.text}</span>
              </button>
            ))}
          </Row>
        )}
        {!browser && method === "key" && (
          <>
            <Row>
              <About title="Send keys" className="flex-[1_1_18rem]">Sent in the <code>Authorization</code> header with every request.</About>
              {newKey("send")}
            </Row>
            {keyRows("send")}
            <Row className="block"><IntegrationGuide inbox={inbox} postBase={postBase} apiKey={fresh.key?.scope === "send" ? fresh.key.value : null} hideUrl /></Row>
          </>
        )}
        {!browser && method === "url" && (
          <>
            <Row>
              <About title="URL keys" className="flex-[1_1_18rem]">Part of the address you paste into the service. Addresses end up in logs.</About>
              {newKey("hook")}
            </Row>
            {keyRows("hook")}
          </>
        )}
        {!browser && method === "signed" && (signingRefused && !inbox.signing_configured ? (
          <Row className="bg-tint">
            <About title={signingRefused} className="flex-[1_1_18rem]">Use a send key or a URL key instead.</About>
            {hasPlans && <Button asChild className={settingsButton}><Link to="/pricing">See plans</Link></Button>}
          </Row>
        ) : (
          <Row className="block"><SigningSetup inbox={inbox} url={url} secret={fresh.secret} onSecret={(secret) => setFresh({ secret })} /></Row>
        ))}
      </Panel>

      <Panel>
        <Row>
          <About heading title="Read messages from a script" className="flex-[1_1_20rem]">A read key can list messages here, including senders’ details. It can’t send any.</About>
          {newKey("read")}
        </Row>
        {keyRows("read")}
        {live("read") && (
          <Row className="block">
            <pre className="overflow-x-auto rounded-xl bg-muted p-3.5 font-mono text-xs leading-relaxed">{`curl '${baseUrl}/v1/inbox/${inboxAddress(inbox)}/messages?unread=1' \\\n  -H 'Authorization: Bearer YOUR_READ_KEY'\n\n# then mark one as read:\ncurl -X PATCH '${baseUrl}/v1/inbox/${inboxAddress(inbox)}/messages/MESSAGE_ID' \\\n  -H 'Authorization: Bearer YOUR_READ_KEY' -H 'Content-Type: application/json' -d '{"read":true}'`}</pre>
          </Row>
        )}
      </Panel>

      <AlertDialog open={!!revoke} onOpenChange={(o) => !o && setRevoke(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Revoke this key?</AlertDialogTitle><AlertDialogDescription>Anything using it will immediately start getting 401.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={async () => { if (!revoke) return; try { await delKey.mutateAsync(revoke); toast.success("Key revoked"); } catch (e) { toast.error((e as Error).message); } setRevoke(null); }}>Revoke</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
