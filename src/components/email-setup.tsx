import { useState } from "react";
import { AlertTriangle, BarChart3, CheckCircle2, ExternalLink, Loader2, Send, X } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { About, ConnectorHead, Panel, PanelTable, Row, settingsButton, settingsField } from "@/components/settings-panel";
import { api, fmtTime, useApiMutation, useDestinations, useDomains, useSenderStats, type StatsTarget } from "@/lib/api";
import { Drawer } from "@/components/inbox/drawer";
import type { DestinationAddress, DnsRecordCheck, ForwardProvider, SendingDomain, TestFailure, TestState } from "@shared/types";
import { cn } from "@/lib/utils";

const SENDING_PAGE = "https://dash.cloudflare.com/?to=/:account/email-service/sending";
const ROUTING_PAGE = "https://dash.cloudflare.com/?to=/:account/email/routing/addresses";

const LINKS = {
  onboard: { href: SENDING_PAGE, label: "Onboard in Cloudflare" },
  verify_email: { href: ROUTING_PAGE, label: "Approve it in Cloudflare" },
  resend_domains: { href: "https://resend.com/domains", label: "Verify in Resend" },
} as const;

const NAME: Record<ForwardProvider, string> = { cloudflare: "Cloudflare", resend: "Resend" };

/** Whether a test has been delivered. Only a tested domain or address can be chosen by an inbox. */
function TestBadge({ test }: { test: TestState }) {
  return test.status === "tested"
    ? <span className="inline-flex items-center gap-1.5 font-semibold text-ok"><CheckCircle2 className="size-4" aria-hidden /> Tested</span>
    : <span className="font-semibold text-muted-foreground">Pending</span>;
}

/** The three states: Pending, Tested, or Error (a failed test), which opens what went wrong and how to fix it. */
function StatusCell({ test, name, onError }: { test: TestState; name: string; onError: () => void }) {
  if (test.status !== "tested" && test.failure) return <Button size="sm" className="bg-destructive text-white hover:bg-destructive/90" aria-label={`Error details for ${name}`} onClick={onError}>Error</Button>;
  return <TestBadge test={test} />;
}

/** What to do about a failed test, in order. */
function stepsFor(f: TestFailure): string[] {
  switch (f.kind) {
    case "not_onboarded": return ["Onboard the domain under Email Sending in Cloudflare.", "Send the test again."];
    case "not_ready": return ["Finish the domain's Email Sending setup in Cloudflare.", "Send the test again."];
    case "email_unverified": return ["Approve the address in Cloudflare (Email Routing → Destination addresses), or test it from a Resend domain.", "Send the test again."];
    case "domain_unverified": return ["Add the DNS records Resend shows for the domain, and wait until it says verified.", "Send the test again."];
    case "not_owned": return ["Use a domain from your own Cloudflare account.", "Send the test again."];
    case "limit": return ["The provider's sending limit was reached. Try again later."];
    case "refused": return ["Create a new API key and connect it again under Email providers.", "Send the test again."];
    default: return ["Send the test again."];
  }
}

/** The error of a failed test: what it is, how to fix it, the records to add, and the Cloudflare page that fixes it. */
function ErrorDrawer({ name, failure, records, onClose, onRetry }: { name: string; failure: TestFailure; records: DnsRecordCheck[]; onClose: () => void; onRetry: () => void }) {
  const link = failure.link ? LINKS[failure.link] : null;
  return (
    <Drawer open onClose={onClose} title={name} footer={<>
      <Button variant="outline" className={settingsButton} onClick={onClose}>Close</Button>
      <Button variant="outline" className={settingsButton} onClick={onRetry}>Send test again</Button>
    </>}>
      <section role="alert" className="flex flex-col gap-1.5">
        <h3 className="font-semibold text-destructive">Error</h3>
        <p className="break-words">{failure.message}</p>
        {failure.at > 0 && <p className="text-[13px] text-muted-foreground">Tried {fmtTime(failure.at)}</p>}
      </section>
      <section className="flex flex-col gap-1.5">
        <h3 className="font-semibold">How to fix it</h3>
        <ol className="list-decimal space-y-1 pl-5">{stepsFor(failure).map((t) => <li key={t}>{t}</li>)}</ol>
      </section>
      {records.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="font-semibold">Records to add</h3>
          {records.map((r) => (
            <div key={r.record} className="rounded-xl border px-4 py-3 font-mono text-xs break-all"><b>{r.record}</b> · TXT · {r.name}<br />{r.status === "wrong" ? <>found <i>{r.found}</i>, needs </> : null}{r.expected}</div>
          ))}
        </section>
      )}
      {link && <Button asChild className={cn(settingsButton, "self-start")}><a href={link.href} target="_blank" rel="noreferrer">{link.label} <ExternalLink /></a></Button>}
    </Drawer>
  );
}

/**
 * The test email: from a domain, to an address. Opened from a domain it has that domain chosen, from an address that address;
 * the other side is chosen here. A failed test is shown on the row it was about, and as a message.
 */
function SendTest({ domains, addresses, from, to, onClose }: {
  domains: SendingDomain[]; addresses: string[]; from?: SendingDomain; to?: string; onClose: () => void;
}) {
  const live = domains.filter((d) => d.enabled || d.provider === "resend");
  const first = from ?? live.find((d) => d.test.status === "tested") ?? live[0];
  const [domain, setDomain] = useState(first ? `${first.provider}/${first.name}` : "");
  const [email, setEmail] = useState(to ?? addresses[0] ?? "");
  const [busy, setBusy] = useState(false);
  const run = useApiMutation((v: { provider: ForwardProvider; domain: string; email: string }) => api<{ tested: boolean; failure?: TestFailure }>("/email/test", { method: "POST", body: v }), [["domains"], ["destinations"]]);
  const go = async () => {
    const [provider, name] = [domain.split("/")[0] as ForwardProvider, domain.slice(domain.indexOf("/") + 1)];
    setBusy(true);
    try {
      const r = await run.mutateAsync({ provider, domain: name, email: email.trim().toLowerCase() });
      if (r.tested) toast.success("Test email delivered");
      else toast.error(r.failure?.message ?? "The test email couldn't be sent.");
      onClose();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <AlertDialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Send a test email</AlertDialogTitle>
          <AlertDialogDescription>If it arrives, the domain and the address both work together.</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-1.5 text-sm font-medium">
          <label htmlFor="test-from">From</label>
          <Select value={domain} onValueChange={setDomain} disabled={!!from}>
            <SelectTrigger id="test-from" className={settingsField}><SelectValue placeholder="Choose a domain" /></SelectTrigger>
            <SelectContent>
              {(["cloudflare", "resend"] as const).map((p) => {
                const list = live.filter((d) => d.provider === p);
                return list.length > 0 && <SelectGroup key={p}><SelectLabel>{NAME[p]}</SelectLabel>{list.map((d) => <SelectItem key={`${p}/${d.name}`} value={`${p}/${d.name}`}>postsink@{d.name}</SelectItem>)}</SelectGroup>;
              })}
            </SelectContent>
          </Select>
        </div>
        <label className="flex flex-col gap-1.5 text-sm font-medium">To
          <Input type="email" required list="test-recipients" autoComplete="off" placeholder="you@example.com" className={settingsField} value={email} disabled={!!to} onChange={(e) => setEmail(e.target.value)} />
          <datalist id="test-recipients">{addresses.map((a) => <option key={a} value={a} />)}</datalist>
          <span className="text-[13px] font-normal text-muted-foreground">An address you can read. Cloudflare on Workers Free needs it approved there.</span>
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={busy || !domain || !email.trim()} onClick={(e) => { e.preventDefault(); void go(); }}>{busy && <Loader2 className="animate-spin" />}Send test</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A figure and what it counts. */
function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border px-4 py-3">
      <div className="text-2xl font-semibold tabular-nums">{children}</div>
      <div className="text-[13px] text-muted-foreground">{label}</div>
    </div>
  );
}

/**
 * What a domain or an address has done: its test, how many emails went through it, which inboxes use it, and the last thing
 * that went wrong. Counts are emails (one email can go to several addresses).
 */
function StatsDrawer({ target, name, test, onClose }: { target: StatsTarget; name: string; test: TestState; onClose: () => void }) {
  const kind = target.kind;
  const { data, isLoading, error } = useSenderStats(target);
  const s = data?.stats;
  return (
    <Drawer open onClose={onClose} title={name} footer={<Button variant="outline" className={settingsButton} onClick={onClose}>Close</Button>}>
      <section className="flex flex-col gap-1.5">
        <h3 className="font-semibold">Status</h3>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{test.status !== "tested" && test.failure ? <span className="font-semibold text-destructive">Error</span> : <TestBadge test={test} />}{test.at && <span className="text-[13px] text-muted-foreground">{test.status === "tested" ? "Last delivered" : "Last tried"} {fmtTime(test.at)}</span>}</div>
      </section>
      {isLoading && <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Counting…</p>}
      {error && <p className="flex items-center gap-2 text-destructive"><AlertTriangle className="size-4" /> Couldn't load stats. {(error as Error).message}</p>}
      {s && (
        <>
          <section className="flex flex-col gap-3">
            <h3 className="font-semibold">{kind === "domain" ? "Emails sent from it" : "Emails sent to it"}</h3>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Figure label="Delivered">{s.sent.toLocaleString()}</Figure>
              <Figure label="Failed">{s.failed.toLocaleString()}</Figure>
              <Figure label="Last 30 days">{s.sent_30d.toLocaleString()}</Figure>
              <Figure label="Last delivered">{s.last_sent_at ? <span className="text-base">{fmtTime(s.last_sent_at)}</span> : "Never"}</Figure>
            </div>
            {s.last_failure && (
              <div role="alert" className="flex flex-col gap-1 rounded-xl border border-destructive/40 px-4 py-3 text-[13px]">
                <span className="font-semibold text-destructive">Last failure · {fmtTime(s.last_failure.at)}</span>
                <span className="break-words">{s.last_failure.message || s.last_failure.code || "The provider didn't say why."}</span>
                {s.last_failure.code && s.last_failure.message && <span className="font-mono text-xs text-muted-foreground">{s.last_failure.code}</span>}
              </div>
            )}
          </section>
          <section className="flex flex-col gap-2.5">
            <h3 className="font-semibold">Categories using it{s.inboxes.length > 0 && <span className="ml-2 font-normal text-muted-foreground">{s.inboxes.length}</span>}</h3>
            {s.inboxes.length === 0
              ? <p className="text-muted-foreground">{kind === "domain" ? "No category sends from this domain." : "No category forwards to this address."}</p>
              : (
                <ul className="divide-y rounded-xl border">
                  {s.inboxes.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
                      <div className="min-w-0">
                        <Link className="font-medium break-words underline-offset-2 hover:underline" to={`/categories/${i.id}?tab=relays`} onClick={onClose}>{i.name}</Link>
                        <div className="text-[13px] text-muted-foreground">{i.forwarding ? "Sending email copies" : "Email copies are off"}{i.last_at ? ` · last ${fmtTime(i.last_at)}` : ""}</div>
                      </div>
                      <div className="text-[13px] tabular-nums text-muted-foreground">{i.sent.toLocaleString()} delivered{i.failed > 0 && <span className="text-destructive"> · {i.failed.toLocaleString()} failed</span>}</div>
                    </li>
                  ))}
                </ul>
              )}
          </section>
          {kind === "domain" && <p className="text-[13px] text-muted-foreground">Counted through the categories that send from this domain as they are set up now.</p>}
        </>
      )}
    </Drawer>
  );
}

/** The sentence under a provider's name: which of its domains can be used. */
const domainNote = (provider: ForwardProvider, readable: boolean) => provider === "resend" && readable
  ? "Domains in your Resend account are listed. Send a test from each; only tested ones can be used by a category."
  : "Add each domain you send from, then send a test. Only tested ones can be used by a category.";

/**
 * One provider's domains. A Cloudflare domain is written down and its DNS looked at; a Resend domain is listed when the key may
 * list them, and typed in when it may not. Either way a domain is pending until a test email from it has been delivered, and
 * only then can an inbox send from it. Whether the domain is yours is the provider's to say, when the test goes out.
 */
export function ProviderDomains({ provider }: { provider: ForwardProvider }) {
  const { data, isLoading, error } = useDomains();
  const { data: addressList } = useDestinations();
  const [name, setName] = useState("");
  const [del, setDel] = useState<SendingDomain | null>(null);
  const [testing, setTesting] = useState<SendingDomain | null>(null);
  const [stats, setStats] = useState<SendingDomain | null>(null);
  const [errored, setErrored] = useState<SendingDomain | null>(null);
  const add = useApiMutation((domain: string) => api<{ domain: SendingDomain }>("/email/domains", { method: "POST", body: { domain, provider } }), [["domains"], ["instance"]]);
  const remove = useApiMutation((domain: string) => api(`/email/domains/${provider}/${encodeURIComponent(domain)}`, { method: "DELETE" }), [["domains"], ["destinations"], ["instance"]]);

  const all = data?.domains ?? [];
  const domains = all.filter((d) => d.provider === provider);
  const known = (addressList?.addresses ?? []).slice().sort((a, b) => Number(b.test.status === "tested") - Number(a.test.status === "tested")).map((a) => a.email);
  return (
    <>
      <Panel>
        <Row>
          <About heading title="Domains" className="flex-[1_1_16rem]">{domainNote(provider, !!data?.resend.domains_readable)}</About>
          <form className="flex flex-wrap gap-2 max-sm:w-full max-sm:flex-nowrap" onSubmit={async (e) => {
            e.preventDefault();
            try {
              const r = await add.mutateAsync(name.trim().toLowerCase());
              setName("");
              if (provider === "resend" || r.domain.dns?.state === "ready") toast.success(`${r.domain.name} added. Send a test next.`);
              else toast.message(`${r.domain.name} added`, { description: "Its DNS records weren’t all found yet. See what’s missing below." });
            } catch (err) { toast.error((err as Error).message); }
          }}>
            <Input required aria-label={`${NAME[provider]} domain to add`} placeholder="example.com" autoCapitalize="none" spellCheck={false} className={cn(settingsField, "w-56 max-sm:w-auto max-sm:flex-1")} value={name} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" className={settingsButton} disabled={add.isPending}>{add.isPending && <Loader2 className="animate-spin" />} Add</Button>
          </form>
        </Row>
        {isLoading && <Row className="justify-start text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Getting your domains…</Row>}
        {error && <Row className="justify-start text-destructive"><AlertTriangle className="size-4" /> Couldn't load domains. {(error as Error).message}</Row>}
        {data && (
          <PanelTable head={[["Domain", "32%"], ["Status", "18%"], ["Stats", "14%"], ["", "36%"]]}>
            {domains.length === 0 && <tr><td colSpan={4} className="text-muted-foreground">No domains yet. Add the domain you send from.</td></tr>}
            {domains.map((d) => (
              <tr key={d.name}>
                <th scope="row" className="font-medium break-words">{d.name}{d.source === "listed" && !d.enabled && <span className="block text-[13px] font-normal text-muted-foreground">Not verified in Resend yet</span>}</th>
                <td data-label="Status"><StatusCell test={d.test} name={d.name} onError={() => setErrored(d)} /></td>
                <td data-label="Stats"><Button variant="outline" className="h-11 rounded-[10px] px-3.5 font-semibold" onClick={() => setStats(d)}><BarChart3 /> Stats</Button></td>
                <td className="max-sm:col-span-full">
                  <div className="flex gap-2 max-sm:[&>:first-child]:flex-1">
                    <Button variant="outline" className="h-11 rounded-[10px] px-3.5 font-semibold" onClick={() => setTesting(d)}><Send /> Send test</Button>
                    {d.source === "added" && <Button variant="outline" className="size-11 rounded-[10px]" aria-label={`Remove ${d.name}`} onClick={() => setDel(d)}><X /></Button>}
                  </div>
                </td>
              </tr>
            ))}
          </PanelTable>
        )}
      </Panel>

      {errored && (() => {
        const d = domains.find((x) => x.name === errored.name) ?? errored;
        const failure = d.test.failure;
        if (!failure || d.test.status === "tested") return null;
        return <ErrorDrawer name={d.name} failure={failure} records={d.dns?.records.filter((r) => r.required && r.status !== "ok") ?? []} onClose={() => setErrored(null)} onRetry={() => { setErrored(null); setTesting(d); }} />;
      })()}
      {stats && <StatsDrawer target={{ kind: "domain", provider, name: stats.name }} name={stats.name} test={domains.find((d) => d.name === stats.name)?.test ?? stats.test} onClose={() => setStats(null)} />}
      {testing && <SendTest domains={all} addresses={known} from={testing} onClose={() => setTesting(null)} />}
      <AlertDialog open={!!del} onOpenChange={(o) => !o && setDel(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {del?.name}?</AlertDialogTitle>
            <AlertDialogDescription>It leaves this list and has to be tested again if you add it back. Categories already sending from it keep their sender, and nothing changes in {NAME[provider]}.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={async () => { if (del) { try { await remove.mutateAsync(del.name); toast.success("Domain removed"); } catch (e) { toast.error((e as Error).message); } setDel(null); } }}>Remove</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The Cloudflare provider: no connection to make, only the domains the Worker may send from. */
export function CloudflareProvider() {
  const { data } = useDomains();
  const connected = !!data?.domains.some((d) => d.provider === "cloudflare" && d.test.status === "tested");
  return (
    <>
      <Panel>
        <ConnectorHead mark="Cf" name="Cloudflare Worker" connected={connected} status={connected ? "Ready to send" : "No domain tested yet"} />
        <Row className="text-muted-foreground"><p>Sends through this Worker's own <code className="font-mono text-[13px]">send_email</code> binding, so there is nothing to connect. Add a domain onboarded for Email Sending in the Cloudflare account this Worker runs in.</p></Row>
      </Panel>
      <ProviderDomains provider="cloudflare" />
    </>
  );
}

/** What each provider made of an address, as one line: "Tested with Cloudflare · Failed with Resend". */
const providerNote = (a: DestinationAddress) =>
  (Object.entries(a.tests) as [ForwardProvider, TestState][])
    .map(([p, s]) => `${s.status === "tested" ? "Tested" : "Failed"} with ${NAME[p]}`).join(" · ");

/**
 * The addresses email goes to: one list for every provider. An address is pending until a test email has been delivered to it,
 * and each provider is tried on its own (it may work with Resend and not with Cloudflare on Workers Free).
 */
export function EmailDestinations() {
  const { data, isLoading, error } = useDestinations();
  const { data: domainList } = useDomains();
  const [email, setEmail] = useState("");
  const [del, setDel] = useState<DestinationAddress | null>(null);
  const [testing, setTesting] = useState<DestinationAddress | null>(null);
  const [stats, setStats] = useState<DestinationAddress | null>(null);
  const [errored, setErrored] = useState<DestinationAddress | null>(null);
  const add = useApiMutation((e: string) => api("/email/addresses", { method: "POST", body: { email: e } }), [["destinations"]]);
  const remove = useApiMutation((id: string) => api(`/email/addresses/${encodeURIComponent(id)}`, { method: "DELETE" }), [["destinations"]]);
  const domains = domainList?.domains ?? [];
  const canTest = domains.length > 0;

  return (
    <>
      <Panel>
        <Row>
          <About heading title="Emails" className="flex-[1_1_16rem]">
            Send a test to each address. Only tested ones can be used by a category.
          </About>
          <form className="flex flex-wrap gap-2 max-sm:w-full max-sm:flex-nowrap" onSubmit={async (e) => {
            e.preventDefault();
            try { await add.mutateAsync(email.trim().toLowerCase()); toast.success(`${email} added`); setEmail(""); } catch (err) { toast.error((err as Error).message); }
          }}>
            <Input type="email" required aria-label="Address to add" placeholder="you@example.com" className={cn(settingsField, "w-56 max-sm:w-auto max-sm:flex-1")} value={email} onChange={(e) => setEmail(e.target.value)} />
            <Button type="submit" className={settingsButton} disabled={add.isPending}>{add.isPending && <Loader2 className="animate-spin" />} Add</Button>
          </form>
        </Row>
        {isLoading && <Row className="justify-start text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Getting your addresses…</Row>}
        {error && <Row className="justify-start text-destructive"><AlertTriangle className="size-4" /> Couldn't load addresses. {(error as Error).message}</Row>}
        {data && (
          <PanelTable head={[["Address", "36%"], ["Status", "18%"], ["Stats", "14%"], ["", "32%"]]}>
            {data.addresses.length === 0 && <tr><td colSpan={4} className="text-muted-foreground">No addresses yet.</td></tr>}
            {data.addresses.map((a) => (
              <tr key={a.id}>
                <th scope="row" className="font-medium break-words">{a.email}{providerNote(a) && <span className="block text-[13px] font-normal text-muted-foreground">{providerNote(a)}</span>}</th>
                <td data-label="Status"><StatusCell test={a.test} name={a.email} onError={() => setErrored(a)} /></td>
                <td data-label="Stats"><Button variant="outline" className="h-11 rounded-[10px] px-3.5 font-semibold" onClick={() => setStats(a)}><BarChart3 /> Stats</Button></td>
                <td className="max-sm:col-span-full">
                  <div className="flex gap-2 max-sm:[&>:first-child]:flex-1">
                    <Button variant="outline" className="h-11 rounded-[10px] px-3.5 font-semibold" disabled={!canTest} title={canTest ? undefined : "Add a domain under Email providers first"} onClick={() => setTesting(a)}><Send /> Send test</Button>
                    <Button variant="outline" className="size-11 rounded-[10px]" aria-label={`Remove ${a.email}`} onClick={() => setDel(a)}><X /></Button>
                  </div>
                </td>
              </tr>
            ))}
          </PanelTable>
        )}
        {data && data.addresses.length > 0 && !canTest && <Row className="text-[13px] text-muted-foreground">Add a domain under <Link className="underline underline-offset-2" to="/settings?tab=providers">Email providers</Link> to send a test.</Row>}
      </Panel>

      {errored && (() => {
        const a = data?.addresses.find((x) => x.id === errored.id) ?? errored;
        const failure = a.test.failure;
        if (!failure || a.test.status === "tested") return null;
        return <ErrorDrawer name={a.email} failure={failure} records={[]} onClose={() => setErrored(null)} onRetry={() => { setErrored(null); setTesting(a); }} />;
      })()}
      {stats && <StatsDrawer target={{ kind: "address", email: stats.email }} name={stats.email} test={data?.addresses.find((x) => x.id === stats.id)?.test ?? stats.test} onClose={() => setStats(null)} />}
      {testing && <SendTest domains={domains} addresses={[]} to={testing.email} onClose={() => setTesting(null)} />}
      <AlertDialog open={!!del} onOpenChange={(o) => !o && setDel(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {del?.email}?</AlertDialogTitle>
            <AlertDialogDescription>
              It leaves this list and has to be tested again if you add it back. Categories already forwarding to it keep doing so.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={async () => { if (del) { try { await remove.mutateAsync(del.id); toast.success("Address removed"); } catch (e) { toast.error((e as Error).message); } setDel(null); } }}>Remove</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
