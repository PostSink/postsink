// Adding a source, and changing one: who it is, how it proves it, how much it may send, and what to set up at its end.

import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CategoryChip, CategoryField } from "@/components/category";
import { CopyButton } from "@/components/copy-button";
import { Segmented } from "@/components/segmented";
import { choiceTile, settingsButton, settingsField } from "@/components/settings-panel";
import { SourceGuide, useAddress } from "@/components/source-guide";
import { SourceIcon } from "@/components/source-icon";
import { TagInput } from "@/components/tag-input";
import { Drawer, drawerActions } from "@/components/inbox/drawer";
import { api, ApiError, MAIL_KEYS, useApiMutation, useBox, useInstance, useRules } from "@/lib/api";
import { categoriesOfSource } from "@/lib/categories";
import { useUiExtension } from "@/lib/extension";
import { settingsPath } from "@/lib/scope";
import { originsFromSite } from "@/lib/site";
import { cn } from "@/lib/utils";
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

export const Label = ({ label, help, children, group }: { label: string; help?: React.ReactNode; children: React.ReactNode; /** Holds more than one control. */ group?: boolean }) => {
  const Tag = group ? "div" : "label";
  return <Tag className="grid gap-1.5" {...(group ? { role: "group", "aria-label": label } : {})}><span className="text-xs font-medium">{label}</span>{children}{help && <span className="text-xs text-pretty text-muted-foreground">{help}</span>}</Tag>;
};

/** Something shown once, to copy. */
export function Once({ title, value, label }: { title: string; value: string; label: string }) {
  return (
    <div role="alert" className="rounded-[10px] border border-amber-500/40 bg-amber-500/5 p-3">
      <p className="flex items-center gap-1.5 font-medium"><KeyRound className="size-3.5" />{title}</p>
      <p className="text-xs text-muted-foreground">Copy it now. It isn't shown again.</p>
      <div className="mt-2 flex items-center gap-2 rounded-lg border bg-background py-1 pr-1 pl-2.5"><code className="min-w-0 flex-1 font-mono text-xs break-all">{value}</code><CopyButton value={value} label={label} size="sm" /></div>
    </div>
  );
}

function OnceFor({ type, shown }: { type: SourceType; shown: { api_key: string | null; secret: string | null } }) {
  const url = useAddress();
  if (shown.secret) return <Once title="Signing secret" value={shown.secret} label="secret" />;
  if (!shown.api_key) return null;
  return type === "url" ? <Once title="Address with its key" value={`${url}?key=${shown.api_key}`} label="address" /> : <Once title="API key" value={shown.api_key} label="key" />;
}

const Limit = ({ max, window: per, set }: { max: string; window: string; set: (p: { max?: string; window?: string }) => void }) => (
  <Label group label="Flood limit" help="Only for this source, so a busy form can't block the others.">
    <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
      <Input type="number" min={1} aria-label="Posts" className={cn(settingsField, "w-20 text-foreground")} value={max} onChange={(e) => set({ max: e.target.value })} />posts every
      <Input type="number" min={10} aria-label="Seconds" className={cn(settingsField, "w-20 text-foreground")} value={per} onChange={(e) => set({ window: e.target.value })} />seconds
    </div>
  </Label>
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
      <Drawer open onClose={onClose} title={`${done.source.name} is added`} about="One thing left: point it at your address." footer={<Button className={cn(settingsButton, "ml-auto max-sm:w-full")} onClick={onClose}>Done</Button>}>
        <OnceFor type={done.source.type} shown={done} />
        <SourceGuide type={done.source.type} turnstile={done.source.turnstile_enabled} value={done.api_key} />
        <p className="text-xs text-muted-foreground">The first post shows up in All Posts.</p>
      </Drawer>
    );
  }
  return (
    <Drawer open onClose={onClose} title="Add source" about="It posts to the same address as everything else."
      footer={<div className={cn(drawerActions, "ml-auto")}>
        <Button variant="outline" className={settingsButton} onClick={onClose}>Cancel</Button>
        <Button type="submit" form="add-source" className={settingsButton} disabled={!ready || create.isPending}>{create.isPending && <Loader2 className="animate-spin" />}Add source</Button>
      </div>}>
      <form id="add-source" onSubmit={save} className="flex flex-col gap-5">
        <Label group label="What is sending?">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {KINDS.map((k) => (
              <button key={k.kind} type="button" aria-pressed={kind === k.kind} onClick={() => pick(k.kind)} className={cn(choiceTile(kind === k.kind), "flex h-9 items-center gap-2 px-2.5 font-medium max-md:h-11")}>
                <SourceIcon type={k.icon} className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{k.title}</span>
              </button>
            ))}
          </div>
        </Label>
        {noSigning ? (
          <div className="rounded-[10px] border bg-tint p-3.5">
            <p className="font-medium">{noSigning}</p>
            <p className="text-xs text-muted-foreground">“Only a URL” works for the same services: the key goes in the address instead.</p>
            <div className="mt-2.5 flex gap-2">{hasPlans && <Button asChild size="sm"><Link to="/pricing">See plans</Link></Button>}<Button type="button" size="sm" variant="outline" onClick={() => pick("url")}>Use a URL instead</Button></div>
          </div>
        ) : (
          <>
            {kind === "webhook" && (
              <Label group label="How it signs" help={scheme === "standard" ? "Svix, Resend, Clerk and others that follow Standard Webhooks." : "Razorpay, or anything that sends a hex HMAC-SHA256 of the body."}>
                <Segmented className="justify-self-start max-sm:justify-self-stretch" label="How it signs" value={scheme} onChange={setScheme} options={[["standard", "Standard Webhooks"], ["hmac_sha256", "HMAC-SHA256"]]} />
              </Label>
            )}
            <Label label="Name"><Input className={settingsField} maxLength={60} value={name ?? info.name} onChange={(e) => setName(e.target.value)} /></Label>
            {kind === "website" && (
              <>
                <Label label="Your website" help={origins.length > 1 ? `Lets in ${origins.map((o) => o.replace(/^https?:\/\//, "")).join(" and ")}. You can add more later.` : "Only forms on this site can post. You can add more later."}>
                  <Input className={settingsField} inputMode="url" autoComplete="off" placeholder="example.com" value={site} onChange={(e) => { setSite(e.target.value); setProblem(null); }} aria-invalid={problem?.field === "allowed_origins"} />
                </Label>
                <Label label="Cloudflare Turnstile key (optional)" help="Adds an “are you human” check."><Input className={settingsField} type="password" autoComplete="off" value={turnstile} onChange={(e) => setTurnstile(e.target.value)} /></Label>
              </>
            )}
            {schemeOf(type) && (
              <Label group label="Signing secret" help={kind === "stripe" ? "Stripe makes this. Add your address there as an endpoint, then paste the secret it shows." : `${info.kind === "github" ? "GitHub" : "The service"} signs every post with it. A wrong signature is refused.`}>
                <div className="flex gap-2">
                  {kind === "stripe" || own
                    ? <Input className={cn(settingsField, "font-mono text-xs")} autoComplete="off" spellCheck={false} placeholder={type === "github" || type === "hmac_sha256" ? "Your secret" : "whsec_…"} aria-label="Signing secret" value={secret} onChange={(e) => { setSecret(e.target.value); setProblem(null); }} aria-invalid={problem?.field === "secret"} />
                    : <span className="flex h-8 flex-1 items-center rounded-lg border border-dashed px-2.5 text-muted-foreground max-md:h-10">Made when you add it</span>}
                  {kind !== "stripe" && <Button type="button" variant="outline" className={settingsButton} onClick={() => { setOwn(!own); setSecret(""); }}>{own ? "Make one" : "Use my own"}</Button>}
                </div>
              </Label>
            )}
            {kind === "stripe" && <SourceGuide type="stripe" />}
            {(kind === "key" || kind === "url") && <p className="text-xs text-muted-foreground">{kind === "key" ? "You get a key to send in the Authorization header." : "You get an address with the key in it. Addresses end up in logs, so use this only where a key can't go anywhere else."}</p>}
            <Label group label="Put its posts in" help="Makes a Sort rule you can change later."><CategoryField one label="Put its posts in" value={into} onChange={setInto} /></Label>
            <Limit max={max} window={per} set={(p) => setLimit((x) => ({ ...x, ...p }))} />
          </>
        )}
        {problem && <p role="alert" className="text-destructive">{problem.message}</p>}
      </form>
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
        <Button variant="ghost" className={cn(settingsButton, "text-destructive hover:text-destructive")} onClick={() => setAsking("delete")}>Remove</Button>
        <div className={drawerActions}>
          <Button variant="outline" className={settingsButton} onClick={onClose}>Cancel</Button>
          <Button className={settingsButton} disabled={patch.isPending || !name.trim() || (s.type === "website" && !origins.length)} onClick={() => void save()}>{patch.isPending && <Loader2 className="animate-spin" />}Save</Button>
        </div>
      </>}>
      {fresh && <OnceFor type={s.type} shown={fresh} />}
      <Label label="Name"><Input className={settingsField} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Label>
      {s.type === "website" && (
        <>
          <Label group label="Allowed websites" help={siteHelp}><TagInput value={origins} onChange={setOrigins} onDraft={(t) => { unadded.current = t; }} max={25} placeholder="https://example.com" inputClassName={settingsField} validate={siteProblem} /></Label>
          <Label group label="Cloudflare Turnstile key" help={s.turnstile_enabled && turnstile === null ? "On. Every post has to pass it." : "Adds an “are you human” check. Leave empty for none."}>
            <div className="flex gap-2">
              <Input className={settingsField} type="password" autoComplete="off" aria-label="Turnstile key" placeholder={s.turnstile_enabled && turnstile === null ? "Saved" : "Optional"} value={turnstile ?? ""} onChange={(e) => setTurnstile(e.target.value)} />
              {s.turnstile_enabled && turnstile === null && <Button type="button" variant="outline" className={settingsButton} onClick={() => setTurnstile("")}>Turn off</Button>}
            </div>
          </Label>
        </>
      )}
      {s.type !== "website" && (
        <Label group label={keyed ? "Key" : "Signing secret"} help={s.type === "stripe" ? "Rolled it in Stripe? Paste the new one." : keyed ? "A new key stops the old one at once." : "A new secret stops the old one at once. Leave this empty to keep it."}>
          <div className="flex gap-2">
            {keyed
              ? <span className="flex h-8 flex-1 items-center rounded-lg border bg-muted/50 px-2.5 font-mono text-xs text-muted-foreground max-md:h-10">{s.key_prefix ? `${s.key_prefix}…` : "No key"}</span>
              : <Input className={cn(settingsField, "font-mono text-xs")} autoComplete="off" spellCheck={false} aria-label="New signing secret" placeholder="Saved" value={secret} onChange={(e) => setSecret(e.target.value)} />}
            {s.type !== "stripe" && <Button type="button" variant="outline" className={settingsButton} disabled={rotate.isPending} onClick={() => setAsking("rotate")}>New {what}</Button>}
          </div>
        </Label>
      )}
      <Label group label="Gets category" help={<>Set by <Link to={`${settingsPath("rules")}&stage=categorize`} onClick={onClose} className="underline underline-offset-2">Sort rules</Link>.</>}>
        <div className="flex min-h-5 flex-wrap gap-1">{filed.length ? filed.map((c) => <CategoryChip key={c.id} category={c} />) : <span className="text-muted-foreground">None</span>}</div>
      </Label>
      <Limit {...limit} set={(p) => setLimit((x) => ({ ...x, ...p }))} />
      <Label label="Daily cap" help="0 means no cap."><Input type="number" min={0} className={cn(settingsField, "w-28")} value={daily} onChange={(e) => setDaily(e.target.value)} /></Label>
      <section className="grid gap-2"><h3 className="text-xs font-medium">How to connect it</h3><SourceGuide type={s.type} turnstile={s.turnstile_enabled} value={fresh?.api_key ? (s.type === "url" ? null : fresh.api_key) : null} /></section>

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
