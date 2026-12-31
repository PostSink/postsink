// Adding a source, and changing one: who it is, how it proves it, how much it may send, and what to set up at its end.

import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { RiKeyLine } from "@remixicon/react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { FieldDescription, FieldError, FieldGroup } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CategoryChip, CategoryField } from "@/components/category";
import { CopyButton } from "@/components/copy-button";
import { Segmented } from "@/components/segmented";
import { Choices, Labelled } from "@/components/settings-panel";
import { SourceGuide, useAddress } from "@/components/source-guide";
import { SourceIcon } from "@/components/source-icon";
import { TagInput } from "@/components/tag-input";
import { Drawer } from "@/components/inbox/drawer";
import { api, ApiError, MAIL_KEYS, useApiMutation, useBox, useInstance, useRules } from "@/lib/api";
import { categoriesOfSource } from "@/lib/categories";
import { useUiExtension } from "@/lib/extension";
import { settingsPath } from "@/lib/scope";
import { originsFromSite } from "@/lib/site";
import { schemeOf, type Source, type SourceType } from "@shared/sources";
import type { Inbox } from "@shared/types";

/** What is sending, as people would say it. "Other webhook" is two ways to sign, chosen after. */
export type Kind = "website" | "github" | "stripe" | "webhook" | "key" | "url";
export const KINDS: { kind: Kind; title: string; icon: SourceType; name: string }[] = [
  { kind: "website", title: "Website form", icon: "website", name: "My website" },
  { kind: "github", title: "GitHub", icon: "github", name: "GitHub" },
  { kind: "stripe", title: "Stripe", icon: "stripe", name: "Stripe" },
  { kind: "webhook", title: "Other webhook", icon: "standard", name: "Webhook" },
  { kind: "key", title: "My own code", icon: "key", name: "My script" },
  { kind: "url", title: "Only a URL", icon: "url", name: "Webhook URL" },
];
const ORIGIN = /^https?:\/\/(\*\.)?[A-Za-z0-9.-]+(:\d+)?$/;
const usualLimit = (type: SourceType) => (type === "website" ? "5" : "60");

/** Something shown once, to copy. */
export function Once({ title, value, label }: { title: string; value: string; label: string }) {
  return (
    <Alert>
      <RiKeyLine /><AlertTitle>{title}</AlertTitle>
      <AlertDescription><p>Copy it now. It isn't shown again.</p><code className="break-all">{value}</code></AlertDescription>
      <AlertAction><CopyButton value={value} label={label} /></AlertAction>
    </Alert>
  );
}

function OnceFor({ type, shown }: { type: SourceType; shown: { api_key: string | null; secret: string | null } }) {
  const url = useAddress();
  if (shown.secret) return <Once title="Signing secret" value={shown.secret} label="secret" />;
  if (!shown.api_key) return null;
  return type === "url" ? <Once title="Address with its key" value={`${url}?key=${shown.api_key}`} label="address" /> : <Once title="API key" value={shown.api_key} label="key" />;
}

const Limit = ({ max, window: per, set }: { max: string; window: string; set: (p: { max?: string; window?: string }) => void }) => (
  <Labelled group label="Flood limit" help="Only for this source, so a busy form can't block the others.">
    <InputGroup>
      <InputGroupInput type="number" min={1} aria-label="Posts" value={max} onChange={(e) => set({ max: e.target.value })} /><InputGroupAddon align="inline-end">posts</InputGroupAddon>
    </InputGroup>
    <InputGroup>
      <InputGroupAddon>every</InputGroupAddon><InputGroupInput type="number" min={10} aria-label="Seconds" value={per} onChange={(e) => set({ window: e.target.value })} /><InputGroupAddon align="inline-end">seconds</InputGroupAddon>
    </InputGroup>
  </Labelled>
);

const siteHelp = <>Press Enter to add another. <code>https://*.example.com</code> covers subdomains.</>;
const siteProblem = (v: string) => (ORIGIN.test(v) ? null : "Use the full address, such as https://example.com");

export function AddSource({ inbox, start = "website", onClose }: { inbox: Inbox; start?: Kind; onClose: () => void }) {
  const [kind, setKind] = useState<Kind>(start);
  const [scheme, setScheme] = useState<"standard" | "hmac_sha256">("standard");
  const type: SourceType = kind === "webhook" ? scheme : kind;
  const info = KINDS.find((k) => k.kind === kind)!;
  const [name, setName] = useState<string | null>(null);
  const [site, setSite] = useState("");
  const [turnstile, setTurnstile] = useState("");
  const [secret, setSecret] = useState("");
  const [own, setOwn] = useState(false);
  const [into, setInto] = useState<string[]>([]);
  const [limit, setLimit] = useState<{ max?: string; window?: string }>({});
  const [problem, setProblem] = useState<{ field?: string; message: string } | null>(null);
  const [done, setDone] = useState<{ source: Source; api_key: string | null; secret: string | null } | null>(null);
  const refused = useInstance().data?.instance.refused?.signing;
  const hasPlans = !!useUiExtension()?.Pricing;
  const noSigning = schemeOf(type) ? refused : undefined;

  const create = useApiMutation((body: unknown) => api<{ source: Source; api_key: string | null; secret: string | null }>(`/inboxes/${inbox.id}/sources`, { method: "POST", body }), [...MAIL_KEYS, ["rules"], ["instance"]]);
  const pick = (k: Kind) => { setKind(k); setProblem(null); setSecret(""); setOwn(false); setLimit({}); };
  const origins = originsFromSite(site);
  const ready = !noSigning && (kind !== "website" || origins.length > 0) && (kind !== "stripe" || !!secret.trim());
  const max = limit.max ?? usualLimit(type);
  const per = limit.window ?? "60";

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || create.isPending) return;
    try {
      setDone(await create.mutateAsync({
        type, name: (name ?? info.name).trim() || info.name, category_id: into[0], rate_limit_max: Number(max), rate_limit_window: Number(per),
        ...(kind === "website" ? { allowed_origins: origins, turnstile_secret: turnstile.trim() } : {}), ...(secret.trim() ? { secret: secret.trim() } : {}),
      }));
    } catch (err) { setProblem({ message: (err as Error).message, field: err instanceof ApiError ? err.field : undefined }); }
  };

  if (done) {
    return (
      <Drawer open onClose={onClose} title={`${done.source.name} is added`} about="One thing left: point it at your address." footer={<Button onClick={onClose}>Done</Button>}>
        <OnceFor type={done.source.type} shown={done} />
        <SourceGuide type={done.source.type} turnstile={done.source.turnstile_enabled} value={done.api_key} />
        <FieldDescription>The first post shows up in All Posts.</FieldDescription>
      </Drawer>
    );
  }
  return (
    <Drawer open onClose={onClose} title="Add source" about="It posts to the same address as everything else."
      footer={<>
        <Button type="submit" form="add-source" disabled={!ready || create.isPending}>{create.isPending && <Spinner />}Add source</Button>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
      </>}>
      <form id="add-source" onSubmit={save}><FieldGroup>
        <Labelled group label="What is sending?"><Choices label="What is sending?" value={kind} onChange={pick} options={KINDS.map((k) => ({ value: k.kind, title: <><SourceIcon type={k.icon} className="size-4" />{k.title}</> }))} /></Labelled>
        {noSigning ? (
          <>
            <Alert><AlertTitle>{noSigning}</AlertTitle><AlertDescription>“Only a URL” works for the same services: the key goes in the address instead.</AlertDescription></Alert>
            {hasPlans && <Button asChild><Link to="/pricing">See plans</Link></Button>}
            <Button type="button" variant="outline" onClick={() => pick("url")}>Use a URL instead</Button>
          </>
        ) : (
          <>
            {kind === "webhook" && (
              <Labelled group label="How it signs" help={scheme === "standard" ? "Svix, Resend, Clerk and others that follow Standard Webhooks." : "Razorpay, or anything that sends a hex HMAC-SHA256 of the body."}>
                <Segmented label="How it signs" value={scheme} onChange={setScheme} options={[["standard", "Standard Webhooks"], ["hmac_sha256", "HMAC-SHA256"]]} />
              </Labelled>
            )}
            <Labelled label="Name"><Input maxLength={60} value={name ?? info.name} onChange={(e) => setName(e.target.value)} /></Labelled>
            {kind === "website" && (
              <>
                <Labelled label="Your website" help={origins.length > 1 ? `Lets in ${origins.map((o) => o.replace(/^https?:\/\//, "")).join(" and ")}. You can add more later.` : "Only forms on this site can post. You can add more later."}>
                  <Input inputMode="url" autoComplete="off" placeholder="example.com" value={site} onChange={(e) => { setSite(e.target.value); setProblem(null); }} aria-invalid={problem?.field === "allowed_origins"} />
                </Labelled>
                <Labelled label="Cloudflare Turnstile key (optional)" help="Adds an “are you human” check."><Input type="password" autoComplete="off" value={turnstile} onChange={(e) => setTurnstile(e.target.value)} /></Labelled>
              </>
            )}
            {schemeOf(type) && (
              <Labelled group label="Signing secret" help={kind === "stripe" ? "Stripe makes this. Add your address there as an endpoint, then paste the secret it shows." : `${info.kind === "github" ? "GitHub" : "The service"} signs every post with it. A wrong signature is refused.`}>
                <div className="flex items-center gap-2">
                  {kind === "stripe" || own
                    ? <Input autoComplete="off" spellCheck={false} placeholder={type === "github" || type === "hmac_sha256" ? "Your secret" : "whsec_…"} aria-label="Signing secret" value={secret} onChange={(e) => { setSecret(e.target.value); setProblem(null); }} aria-invalid={problem?.field === "secret"} />
                    : <Input disabled aria-label="Signing secret" placeholder="Made when you add it" />}
                  {kind !== "stripe" && <Button type="button" variant="outline" onClick={() => { setOwn(!own); setSecret(""); }}>{own ? "Make one" : "Use my own"}</Button>}
                </div>
              </Labelled>
            )}
            {kind === "stripe" && <SourceGuide type="stripe" />}
            {(kind === "key" || kind === "url") && <FieldDescription>{kind === "key" ? "You get a key to send in the Authorization header." : "You get an address with the key in it. Addresses end up in logs, so use this only where a key can't go anywhere else."}</FieldDescription>}
            <Labelled group label="Put its posts in" help="Makes a Sort rule you can change later."><CategoryField one label="Put its posts in" value={into} onChange={setInto} /></Labelled>
            <Limit max={max} window={per} set={(p) => setLimit((x) => ({ ...x, ...p }))} />
          </>
        )}
        {problem && <FieldError>{problem.message}</FieldError>}
      </FieldGroup></form>
    </Drawer>
  );
}

export function EditSource({ inbox, source: s, onClose }: { inbox: Inbox; source: Source; onClose: () => void }) {
  const box = useBox().data;
  const rules = useRules(inbox.id).data?.rules ?? [];
  const [name, setName] = useState(s.name);
  const [origins, setOrigins] = useState(s.allowed_origins);
  /** Null: leave the Turnstile key as it is, which is never shown. */
  const [turnstile, setTurnstile] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [limit, setLimit] = useState({ max: String(s.rate_limit_max), window: String(s.rate_limit_window) });
  const [daily, setDaily] = useState(String(s.daily_limit));
  const [fresh, setFresh] = useState<{ api_key: string | null; secret: string | null } | null>(null);
  const [asking, setAsking] = useState<"rotate" | "delete" | null>(null);
  /** Typed into the websites box and not taken as an address. */
  const unadded = useRef("");
  const at = `/inboxes/${inbox.id}/sources/${s.id}`;
  const keys = [...MAIL_KEYS, ["rules"]];
  const patch = useApiMutation((body: unknown) => api(at, { method: "PATCH", body }), keys);
  const rotate = useApiMutation(() => api<{ api_key: string | null; secret: string | null }>(`${at}/rotate`, { method: "POST" }), keys);
  const remove = useApiMutation(() => api(at, { method: "DELETE" }), keys);
  const keyed = s.type === "key" || s.type === "url";
  const what = keyed ? "key" : "secret";
  const filed = categoriesOfSource(rules, s.id).flatMap((id) => box?.categories.find((c) => c.id === id) ?? []);

  const save = async () => {
    if (unadded.current.trim()) { toast.error(`“${unadded.current.trim()}” isn't a website address yet. Fix it or clear it.`); return; }
    try {
      await patch.mutateAsync({
        name, rate_limit_max: Number(limit.max), rate_limit_window: Number(limit.window), daily_limit: Number(daily),
        ...(s.type === "website" ? { allowed_origins: origins, ...(turnstile === null ? {} : { turnstile_secret: turnstile }) } : {}), ...(secret.trim() ? { secret: secret.trim() } : {}),
      });
      toast.success("Source saved");
      onClose();
    } catch (e) { toast.error((e as Error).message); }
  };
  const confirm = async () => {
    const doing = asking;
    setAsking(null);
    try {
      if (doing === "rotate") setFresh(await rotate.mutateAsync(undefined as never));
      else { await remove.mutateAsync(undefined as never); toast.success(`${s.name} removed`); onClose(); }
    } catch (e) { toast.error((e as Error).message); }
  };

  return (
    <Drawer open onClose={onClose} title={s.name} about={KINDS.find((k) => k.kind === s.type)?.title ?? "Other webhook"}
      footer={<>
        <Button disabled={patch.isPending || !name.trim() || (s.type === "website" && !origins.length)} onClick={() => void save()}>{patch.isPending && <Spinner />}Save</Button>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button variant="destructive" onClick={() => setAsking("delete")}>Remove</Button>
      </>}>
      {fresh && <OnceFor type={s.type} shown={fresh} />}
      <Labelled label="Name"><Input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Labelled>
      {s.type === "website" && (
        <>
          <Labelled group label="Allowed websites" help={siteHelp}><TagInput value={origins} onChange={setOrigins} onDraft={(t) => { unadded.current = t; }} max={25} placeholder="https://example.com" validate={siteProblem} /></Labelled>
          <Labelled group label="Cloudflare Turnstile key" help={s.turnstile_enabled && turnstile === null ? "On. Every post has to pass it." : "Adds an “are you human” check. Leave empty for none."}>
            <div className="flex items-center gap-2">
              <Input type="password" autoComplete="off" aria-label="Turnstile key" placeholder={s.turnstile_enabled && turnstile === null ? "Saved" : "Optional"} value={turnstile ?? ""} onChange={(e) => setTurnstile(e.target.value)} />
              {s.turnstile_enabled && turnstile === null && <Button type="button" variant="outline" onClick={() => setTurnstile("")}>Turn off</Button>}
            </div>
          </Labelled>
        </>
      )}
      {s.type !== "website" && (
        <Labelled group label={keyed ? "Key" : "Signing secret"} help={s.type === "stripe" ? "Rolled it in Stripe? Paste the new one." : keyed ? "A new key stops the old one at once." : "A new secret stops the old one at once. Leave this empty to keep it."}>
          <div className="flex items-center gap-2">
            {keyed
              ? <Input disabled aria-label="Key" value={s.key_prefix ? `${s.key_prefix}…` : "No key"} />
              : <Input autoComplete="off" spellCheck={false} aria-label="New signing secret" placeholder="Saved" value={secret} onChange={(e) => setSecret(e.target.value)} />}
            {s.type !== "stripe" && <Button type="button" variant="outline" disabled={rotate.isPending} onClick={() => setAsking("rotate")}>New {what}</Button>}
          </div>
        </Labelled>
      )}
      <Labelled group label="Gets category" help={<>Set by <Link to={`${settingsPath("rules")}&stage=categorize`} onClick={onClose} >Sort rules</Link>.</>}>
        <div className="flex flex-wrap gap-2">{filed.length ? filed.map((c) => <CategoryChip key={c.id} category={c} />) : <FieldDescription>None</FieldDescription>}</div>
      </Labelled>
      <Limit {...limit} set={(p) => setLimit((x) => ({ ...x, ...p }))} />
      <Labelled label="Daily cap" help="0 means no cap."><Input type="number" min={0} value={daily} onChange={(e) => setDaily(e.target.value)} /></Labelled>
      <Labelled group label="How to connect it"><SourceGuide type={s.type} turnstile={s.turnstile_enabled} value={fresh?.api_key ? (s.type === "url" ? null : fresh.api_key) : null} /></Labelled>

      <AlertDialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking === "rotate" ? `Make a new ${what}?` : `Remove ${s.name}?`}</AlertDialogTitle>
            <AlertDialogDescription>{asking === "rotate" ? `The old ${what} stops working at once. ${s.name} is refused until it has the new one.` : "It can't post any more. What it sent stays, and rules only for it are switched off."}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => void confirm()}>{asking === "rotate" ? `Make new ${what}` : "Remove"}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Drawer>
  );
}
