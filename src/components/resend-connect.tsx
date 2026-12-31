import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { RiArrowRightLine, RiExternalLinkLine } from "@remixicon/react";
import { toast } from "sonner";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { About, ConnectorHead, Panel, Row } from "@/components/settings-panel";
import { ProviderDomains } from "@/components/email-setup";
import { api, ApiError, useApiMutation, useInstanceSoon } from "@/lib/api";

const KEYS_PAGE = "https://resend.com/api-keys";
/** Resend keys are "re_" plus about thirty characters, so the check starts by itself once that much is pasted. */
const looksWhole = (k: string, url = "") => (url.trim() ? k.length >= 20 : k.startsWith("re_") && k.length >= 30);

/**
 * Connect Resend: click "Create API key" (Resend opens in a new tab), paste the key, and it's checked by itself. With `returnTo`,
 * a working key sends you straight back to the page that asked for it.
 */
export function ResendConnect({ returnTo }: { returnTo: string | null }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: instance } = useInstanceSoon();
  const connected = !!instance?.instance.resend.configured;
  const fromEnv = instance?.instance.resend.source === "env";
  const [replacing, setReplacing] = useState(false);
  const [key, setKey] = useState("");
  /** Where the key is used, when that isn't Resend itself. Empty for Resend. */
  const [url, setUrl] = useState("");
  const [custom, setCustom] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const disconnect = useApiMutation(() => api("/resend/key", { method: "DELETE" }), [["instance"], ["domains"]]);

  const submit = async (value: string) => {
    const k = value.trim();
    if (busy || !k) return;
    const id = ++run.current;
    setBusy(true); setError(null);
    try {
      await api("/resend/key", { method: "PUT", body: { key: k, url: custom ? url.trim() : "" } });
      if (run.current !== id) return;
      setKey(""); setUrl(""); setCustom(false); setDone(!!returnTo);
      await Promise.all(["instance", "domains"].map((x) => qc.invalidateQueries({ queryKey: [x] })));
      setReplacing(false);
      if (!returnTo) toast.success("Connected");
    } catch (e) {
      if (run.current === id) setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally { if (run.current === id) setBusy(false); }
  };

  useEffect(() => {
    if (busy || done || error || !looksWhole(key.trim(), custom ? url : "")) return;
    const t = setTimeout(() => void submit(key), 700);
    return () => clearTimeout(t);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!done || !returnTo) return;
    const t = setTimeout(() => navigate(returnTo), 1800);
    return () => clearTimeout(t);
  }, [done, returnTo, navigate]);

  const showConnected = done || (connected && !replacing);
  return (
    <>
      <Panel>
        <ConnectorHead name="Resend" connected={showConnected || connected} status={done ? (returnTo ? "Connected. Taking you back…" : "Connected") : connected ? "Connected" : "Not connected"}>
          {showConnected && (
            <>
              {returnTo && <Button onClick={() => navigate(returnTo)}>Continue <RiArrowRightLine /></Button>}
              {!fromEnv && <Button variant="outline" onClick={() => { setDone(false); setUrl(instance?.instance.resend.url ?? ""); setCustom(!!instance?.instance.resend.url); setReplacing(true); }}>Use a different key</Button>}
              {!fromEnv && (
                <Button variant="outline" disabled={disconnect.isPending} onClick={async () => { try { await disconnect.mutateAsync(undefined as never); setDone(false); toast.success("Disconnected"); } catch (e) { toast.error((e as Error).message); } }}>
                  {disconnect.isPending && <Spinner />} Disconnect
                </Button>
              )}
            </>
          )}
          {!showConnected && connected && <Button variant="outline" onClick={() => { run.current++; setReplacing(false); setBusy(false); setError(null); setKey(""); }}>Cancel</Button>}
        </ConnectorHead>

        {showConnected ? (
          <>
            {instance?.instance.resend.url && <Row><About title="API address">Calls go to this address instead of Resend.</About><code className="text-xs break-all">{instance.instance.resend.url}</code></Row>}
            {fromEnv && <Row><FieldDescription>This key comes from the <code>RESEND_API_KEY</code> Worker secret, so it can only be changed there.</FieldDescription></Row>}
          </>
        ) : (
          <>
            {instance?.instance.resend.unreadable && <Row><FieldDescription>The saved key can't be read any more. Create a new one.</FieldDescription></Row>}
            <Row orientation="responsive">
              <About title="1. Create an API key">Resend opens in a new tab.</About>
              <Button asChild variant="outline"><a href={KEYS_PAGE} target="_blank" rel="noreferrer">Create API key on Resend <RiExternalLinkLine /></a></Button>
            </Row>
            <Row><About title="2. Choose its access">Full access lets PostSink list your domains. With sending access you add them yourself.</About></Row>
            {custom ? (
              <Field>
                <FieldLabel htmlFor="resend-url">API address</FieldLabel>
                <InputGroup>
                  <InputGroupInput id="resend-url" type="url" autoComplete="off" spellCheck={false} placeholder="https://mail.example.com" value={url} disabled={busy} onChange={(e) => { setUrl(e.target.value); setError(null); }} />
                  <InputGroupAddon align="inline-end"><InputGroupButton disabled={busy} onClick={() => { setCustom(false); setUrl(""); setError(null); }}>Use Resend</InputGroupButton></InputGroupAddon>
                </InputGroup>
                <FieldDescription>Where to send requests, for a server that works like Resend. Leave empty for Resend.</FieldDescription>
              </Field>
            ) : (
              <Row orientation="responsive">
                <About title="Not using Resend itself?">A server that works the same way can be used instead.</About>
                <Button type="button" variant="outline" onClick={() => setCustom(true)}>Set the API address</Button>
              </Row>
            )}
            <form onSubmit={(e) => { e.preventDefault(); void submit(key); }}>
              <Field data-invalid={!!error || undefined}>
                <FieldLabel htmlFor="resend-key">3. Paste it here</FieldLabel>
                <div className="flex gap-2">
                  <Input id="resend-key" type="password" required autoComplete="off" spellCheck={false} placeholder={custom ? "API key" : "re_…"} aria-invalid={!!error}
                    value={key} disabled={busy} onChange={(e) => { setKey(e.target.value); setError(null); }}
                    onPaste={(e) => { const t = e.clipboardData.getData("text").trim(); if (looksWhole(t, custom ? url : "")) { e.preventDefault(); setKey(t); void submit(t); } }} />
                  <Button type="submit" disabled={busy}>{busy && <Spinner />}Connect</Button>
                </div>
                {error && <FieldError>{error}</FieldError>}
              </Field>
            </form>
            <Row><FieldDescription>Your key is stored encrypted and never shown again.</FieldDescription></Row>
          </>
        )}
      </Panel>
      {showConnected && <ProviderDomains provider="resend" />}
    </>
  );
}
