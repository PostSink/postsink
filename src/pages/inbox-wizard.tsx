import { useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, Copy, Inbox as InboxIcon, Loader2, MailPlus, PartyPopper, Rocket } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { KINDS, kindPreset } from "@/lib/kinds";
import { cn } from "@/lib/utils";
import { IntegrationGuide } from "@/components/integration-guide";
import { CopyButton } from "@/components/copy-button";
import { OnboardingShell, PageHeading } from "@/components/onboarding-shell";
import { ModeField, draftToBody, emptyDraft, type Draft } from "@/components/inbox-form";
import { api, MAIL_KEYS, useInstance, useApiMutation } from "@/lib/api";
import { originsFromSite, senderDomainFromSite } from "@/lib/site";
import type { Inbox } from "@shared/types";

const steps = [
  { id: "inbox", title: "Your category", hint: "Name and website" },
  { id: "live", title: "Live", hint: "Add it to your site" },
] as const;

function validate(d: Draft, site: string): string | null {
  if (!d.name.trim()) return "Give it a name";
  if (d.mode === "browser" && originsFromSite(site).length === 0) return "Enter your website, e.g. example.com";
  return null;
}

const initialDraft = (): Draft => ({ ...emptyDraft(), ...kindPreset("form"), name: "Contact form" });
const DEFAULT_NAMES = new Set(["Contact form", "Webhook", "Notifications"]);

export default function InboxWizard() {
  const [params] = useSearchParams();
  const first = params.get("first") === "1";
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: instance } = useInstance();
  const [d, setD] = useState<Draft>(initialDraft);
  const [site, setSite] = useState("");
  const [done, setDone] = useState<{ inbox: Inbox; apiKey: string | null } | null>(null);
  const derivedDomain = useRef("");
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));

  // The website drives the allowed websites and, until edited, the domain copies would be sent from.
  const onSite = (value: string) => {
    setSite(value);
    const suggestion = senderDomainFromSite(value);
    setD((x) => {
      const untouched = x.sender_domain === "" || x.sender_domain === derivedDomain.current;
      derivedDomain.current = suggestion;
      return { ...x, allowed_origins: originsFromSite(value), ...(untouched ? { sender_domain: suggestion } : {}) };
    });
  };

  const create = useApiMutation((body: unknown) => api<{ inbox: Inbox; api_key: string | null }>("/inboxes", { method: "POST", body }), [...MAIL_KEYS, ["instance"]]);
  const err = validate(d, site);
  const postBase = instance?.instance.post_base ?? `${location.origin}/inbox`;
  const current = done ? steps.length : 0;

  const save = async () => {
    try {
      const r = await create.mutateAsync(draftToBody(d));
      // Wait for the fresh list: the pages we go to next read it, and a cached copy from before this inbox existed would bounce us back here.
      await qc.refetchQueries({ queryKey: ["inboxes"], type: "all" });
      setDone({ inbox: r.inbox, apiKey: r.api_key });
    } catch (e) { toast.error((e as Error).message); }
  };

  const footer = done ? (
    <>
      <Button variant="ghost" size="lg" onClick={() => navigate(`/categories/${done.inbox.id}`)}>Category settings</Button>
      <Button size="lg" onClick={() => navigate(`/mail/category/${done.inbox.id}`)}>Open messages <ArrowRight /></Button>
    </>
  ) : (
    <>
      <span />
      <div className="flex items-center gap-3">
        {err && <span className="hidden text-xs text-muted-foreground sm:inline">{err}</span>}
        <Button size="lg" type="submit" form="inbox-form" disabled={!!err || create.isPending}>{create.isPending ? <Loader2 className="animate-spin" /> : <Rocket />} Create category</Button>
      </div>
    </>
  );

  return (
    <OnboardingShell
      title={first ? "Welcome to PostSink" : "New category"}
      tagline={first ? "Create your first category. It takes a minute, and no email is needed." : "Each category collects the messages from one form or app, all in your one inbox."}
      steps={steps}
      current={current}
      wide={!!done}
      footer={footer}
      exit={first && !done ? undefined : { label: "Close", onClick: () => navigate(done ? "/mail" : "/mail") }}
      note="Messages are stored in your own Cloudflare database. Nobody else sits in the middle."
    >
      {done ? (
        <>
          <div className="mb-8 space-y-3">
            <div className="relative flex size-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
              <span aria-hidden className="absolute inset-0 rounded-2xl bg-primary/40 motion-safe:animate-ping [animation-iteration-count:2]" />
              <PartyPopper className="relative size-7 animate-in zoom-in-50 duration-500" />
            </div>
            <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">{done.inbox.name} is ready</h2>
            <p className="text-base text-muted-foreground md:text-lg">Post to it from your site and the messages show up under this category.</p>
          </div>
          <div className="space-y-4">
            {done.apiKey && (
              <Alert className="border-amber-500/40 bg-amber-500/5"><Copy /><AlertTitle>Copy your secret key now — shown once</AlertTitle>
                <AlertDescription><div className="mt-1 flex items-center gap-2 rounded-md border bg-background px-3 py-2 font-mono text-sm"><span className="min-w-0 flex-1 break-all">{done.apiKey}</span><CopyButton value={done.apiKey} label="Secret key" /></div></AlertDescription></Alert>
            )}
            <IntegrationGuide inbox={done.inbox} postBase={postBase} apiKey={done.apiKey} />
            <div className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><MailPlus className="size-5" /></span>
                {/* With accounts, a new form may already email its owner (the service's `defaultEmail`). */}
                {done.inbox.forward_enabled && done.inbox.forward_to.length
                  ? <div><div className="font-medium">Each message is also emailed to {done.inbox.forward_to.join(", ")}</div><p className="text-sm text-muted-foreground">Change the address or switch it off under Relays.</p></div>
                  : <div><div className="font-medium">Also email me a copy?</div><p className="text-sm text-muted-foreground">Optional. Messages are already saved under this category.</p></div>}
              </div>
              <Button variant="outline" size="lg" className="shrink-0" onClick={() => navigate(`/categories/${done.inbox.id}?tab=relays`)}>{done.inbox.forward_enabled && done.inbox.forward_to.length ? "Email settings" : "Yes, set up email"}</Button>
            </div>
          </div>
        </>
      ) : (
        <>
          <PageHeading title="Name your category" subtitle="Every form or app gets its own category in your one inbox, so you can see each on its own or all together." icon={<InboxIcon className="size-6" />} />
          <form id="inbox-form" className="contents" onSubmit={(e) => { e.preventDefault(); if (!err && !create.isPending) void save(); }}>
          <FieldGroup>
            <Field>
              <FieldLabel>What is it for?</FieldLabel>
              <RadioGroup value={d.kind} className="grid gap-3 sm:grid-cols-3"
                onValueChange={(v) => {
                  const kind = v as typeof d.kind;
                  // Starting settings for this kind (only now, at creation). Keep a name the person typed themselves.
                  setD((x) => ({ ...x, ...kindPreset(kind), name: DEFAULT_NAMES.has(x.name) || !x.name ? ({ form: "Contact form", webhook: "Webhook", generic: "Notifications" })[kind] : x.name }));
                }}>
                {KINDS.map((k) => (
                  <label key={k.value} htmlFor={`kind-${k.value}`} className={cn("flex cursor-pointer flex-col gap-2 rounded-lg border p-3 transition-colors", d.kind === k.value ? "border-primary bg-primary/5" : "hover:bg-muted/50")}>
                    <span className="flex items-center gap-2 text-sm font-medium"><RadioGroupItem value={k.value} id={`kind-${k.value}`} /><k.icon className="size-4" />{k.title}</span>
                    <span className="text-xs text-muted-foreground">{k.text}</span>
                  </label>
                ))}
              </RadioGroup>
            </Field>
            <Field>
              <FieldLabel htmlFor="name">Name</FieldLabel>
              <Input id="name" className="h-12 text-base" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="Portfolio contact form" />
            </Field>
            {d.kind === "generic" && <ModeField d={d} set={set} />}
            {d.mode === "browser" && (
              <Field>
                <FieldLabel htmlFor="site">Your website</FieldLabel>
                <Input id="site" className="h-12 text-base" inputMode="url" autoComplete="off" placeholder="example.com" value={site} onChange={(e) => onSite(e.target.value)} />
              </Field>
            )}
          </FieldGroup>
          </form>
        </>
      )}
    </OnboardingShell>
  );
}
