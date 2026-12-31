import { useState } from "react";
import { RiAlertLine, RiBarChartLine, RiCheckboxCircleLine, RiCloseLine, RiExternalLinkLine, RiSendPlaneLine } from "@remixicon/react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Table, TableBody, TableCell, TableHead, TableRow } from "@/components/ui/table";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { About, ConnectorHead, Labelled, Panel, PanelTable, Row } from "@/components/settings-panel";
import { api, fmtTime, useApiMutation, useDestinations, useDomains, useSenderStats, type StatsTarget } from "@/lib/api";
import { Drawer } from "@/components/inbox/drawer";
import type { DestinationAddress, DnsRecordCheck, ForwardProvider, SendingDomain, TestFailure, TestState } from "@shared/types";
import { settingsPath } from "@/lib/scope";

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
  return test.status === "tested" ? <Badge variant="secondary"><RiCheckboxCircleLine aria-hidden />Tested</Badge> : <Badge variant="outline">Pending</Badge>;
}

/** The three states: Pending, Tested, or Error (a failed test), which opens what went wrong and how to fix it. */
function StatusCell({ test, name, onError }: { test: TestState; name: string; onError: () => void }) {
  if (test.status !== "tested" && test.failure) return <Button variant="destructive" size="sm" aria-label={`Error details for ${name}`} onClick={onError}>Error</Button>;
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
      {link && <Button asChild><a href={link.href} target="_blank" rel="noreferrer">{link.label} <RiExternalLinkLine /></a></Button>}
      <Button variant="outline" onClick={onRetry}>Send test again</Button>
      <Button variant="outline" onClick={onClose}>Close</Button>
    </>}>
      <Alert variant="destructive"><RiAlertLine /><AlertTitle>{failure.message}</AlertTitle>{failure.at > 0 && <AlertDescription>Tried {fmtTime(failure.at)}</AlertDescription>}</Alert>
      <Labelled group label="How to fix it"><ol className="list-decimal pl-4 text-sm">{stepsFor(failure).map((t) => <li key={t}>{t}</li>)}</ol></Labelled>
      {records.length > 0 && (
        <Labelled group label="Records to add">
          <ItemGroup>{records.map((r) => (
            <Item key={r.record} role="listitem" variant="outline">
              <ItemContent><ItemTitle>{r.record} · TXT</ItemTitle><code className="text-xs break-all">{r.name}<br />{r.status === "wrong" ? <>found <i>{r.found}</i>, needs </> : null}{r.expected}</code></ItemContent>
            </Item>
          ))}</ItemGroup>
        </Labelled>
      )}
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
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="test-from">From</FieldLabel>
            <Select value={domain} onValueChange={setDomain} disabled={!!from}>
              <SelectTrigger id="test-from"><SelectValue placeholder="Choose a domain" /></SelectTrigger>
              <SelectContent>
                {(["cloudflare", "resend"] as const).map((p) => {
                  const list = live.filter((d) => d.provider === p);
                  return list.length > 0 && <SelectGroup key={p}><SelectLabel>{NAME[p]}</SelectLabel>{list.map((d) => <SelectItem key={`${p}/${d.name}`} value={`${p}/${d.name}`}>postsink@{d.name}</SelectItem>)}</SelectGroup>;
                })}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="test-to">To</FieldLabel>
            <Input id="test-to" type="email" required list="test-recipients" autoComplete="off" placeholder="you@example.com" value={email} disabled={!!to} onChange={(e) => setEmail(e.target.value)} />
            <datalist id="test-recipients">{addresses.map((a) => <option key={a} value={a} />)}</datalist>
            <FieldDescription>An address you can read. Cloudflare on Workers Free needs it approved there.</FieldDescription>
          </Field>
        </FieldGroup>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={busy || !domain || !email.trim()} onClick={(e) => { e.preventDefault(); void go(); }}>{busy && <Spinner />}Send test</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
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
    <Drawer open onClose={onClose} title={name} footer={<Button variant="outline" onClick={onClose}>Close</Button>}>
      <div className="flex flex-wrap items-center gap-2">
        {test.status !== "tested" && test.failure ? <Badge variant="destructive">Error</Badge> : <TestBadge test={test} />}
        {test.at && <span className="text-sm text-muted-foreground">{test.status === "tested" ? "Last delivered" : "Last tried"} {fmtTime(test.at)}</span>}
      </div>
      {isLoading && <Spinner />}
      {error && <Alert variant="destructive"><RiAlertLine /><AlertTitle>Couldn't load stats</AlertTitle><AlertDescription>{(error as Error).message}</AlertDescription></Alert>}
      {s && (
        <>
          <Labelled group label={kind === "domain" ? "Emails sent from it" : "Emails sent to it"}>
            <Table><TableBody>
              {([["Delivered", s.sent.toLocaleString()], ["Failed", s.failed.toLocaleString()], ["Last 30 days", s.sent_30d.toLocaleString()], ["Last delivered", s.last_sent_at ? fmtTime(s.last_sent_at) : "Never"]] as const).map(([k, v]) => <TableRow key={k}><TableHead scope="row">{k}</TableHead><TableCell>{v}</TableCell></TableRow>)}
            </TableBody></Table>
          </Labelled>
          {s.last_failure && (
            <Alert variant="destructive"><RiAlertLine /><AlertTitle>Last failure · {fmtTime(s.last_failure.at)}</AlertTitle>
              <AlertDescription><p>{s.last_failure.message || s.last_failure.code || "The provider didn't say why."}</p>{s.last_failure.code && s.last_failure.message && <code>{s.last_failure.code}</code>}</AlertDescription>
            </Alert>
          )}
          <Labelled group label="Using it" help={kind === "domain" ? "Counted from the inbox as it is set up now." : undefined}>
            {s.inboxes.length === 0
              ? <FieldDescription>{kind === "domain" ? "Nothing is sent from this domain." : "Nothing is relayed to this address."}</FieldDescription>
              : (
                <ItemGroup>{s.inboxes.map((i) => (
                  <Item key={i.id} asChild variant="outline"><Link to={settingsPath("relays")} onClick={onClose}>
                    <ItemContent><ItemTitle>{i.name}</ItemTitle><ItemDescription>{i.forwarding ? "Sending email copies" : "Email copies are off"}{i.last_at ? ` · last ${fmtTime(i.last_at)}` : ""}</ItemDescription></ItemContent>
                    <ItemActions><Badge variant="secondary">{i.sent.toLocaleString()} delivered</Badge>{i.failed > 0 && <Badge variant="destructive">{i.failed.toLocaleString()} failed</Badge>}</ItemActions>
                  </Link></Item>
                ))}</ItemGroup>
              )}
          </Labelled>
        </>
      )}
    </Drawer>
  );
}

/** The sentence under a provider's name: which of its domains can be used. */
const domainNote = (provider: ForwardProvider, readable: boolean) => provider === "resend" && readable
  ? "Domains in your Resend account are listed. Send a test from each; only tested ones can be used."
  : "Add each domain you send from, then send a test. Only tested ones can be used.";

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
        <Row orientation="responsive">
          <About title="Domains">{domainNote(provider, !!data?.resend.domains_readable)}</About>
          <form className="flex flex-1 gap-2" onSubmit={async (e) => {
            e.preventDefault();
            try {
              const r = await add.mutateAsync(name.trim().toLowerCase());
              setName("");
              if (provider === "resend" || r.domain.dns?.state === "ready") toast.success(`${r.domain.name} added. Send a test next.`);
              else toast.message(`${r.domain.name} added`, { description: "Its DNS records weren’t all found yet. See what’s missing below." });
            } catch (err) { toast.error((err as Error).message); }
          }}>
            <Input required aria-label={`${NAME[provider]} domain to add`} placeholder="example.com" autoCapitalize="none" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" disabled={add.isPending}>{add.isPending && <Spinner />} Add</Button>
          </form>
        </Row>
        {isLoading && <Row><Spinner /><FieldDescription>Getting your domains…</FieldDescription></Row>}
        {error && <FieldError>Couldn't load domains. {(error as Error).message}</FieldError>}
        {data && (
          <PanelTable head={["Domain", "Status", "Stats", ""]}>
            {domains.length === 0 && <TableRow><TableCell colSpan={4}>No domains yet. Add the domain you send from.</TableCell></TableRow>}
            {domains.map((d) => (
              <TableRow key={d.name}>
                <TableCell>{d.name}{d.source === "listed" && !d.enabled && <FieldDescription>Not verified in Resend yet</FieldDescription>}</TableCell>
                <TableCell><StatusCell test={d.test} name={d.name} onError={() => setErrored(d)} /></TableCell>
                <TableCell><Button variant="outline" size="sm" onClick={() => setStats(d)}><RiBarChartLine /> Stats</Button></TableCell>
                <TableCell>
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={() => setTesting(d)}><RiSendPlaneLine /> Send test</Button>
                    {d.source === "added" && <Button variant="ghost" size="icon-sm" aria-label={`Remove ${d.name}`} onClick={() => setDel(d)}><RiCloseLine /></Button>}
                  </div>
                </TableCell>
              </TableRow>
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
            <AlertDialogDescription>It leaves this list and has to be tested again if you add it back. An inbox already sending from it keeps its sender, and nothing changes in {NAME[provider]}.</AlertDialogDescription>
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
        <ConnectorHead name="Cloudflare Worker" connected={connected} status={connected ? "Ready to send" : "No domain tested yet"} />
        <Row><FieldDescription>Sends through this Worker's own <code>send_email</code> binding, so there is nothing to connect. Add a domain onboarded for Email Sending in the Cloudflare account this Worker runs in.</FieldDescription></Row>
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
        <Row orientation="responsive">
          <About title="Emails">
            Send a test to each address. Only tested ones can be used.
          </About>
          <form className="flex flex-1 gap-2" onSubmit={async (e) => {
            e.preventDefault();
            try { await add.mutateAsync(email.trim().toLowerCase()); toast.success(`${email} added`); setEmail(""); } catch (err) { toast.error((err as Error).message); }
          }}>
            <Input type="email" required aria-label="Address to add" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Button type="submit" disabled={add.isPending}>{add.isPending && <Spinner />} Add</Button>
          </form>
        </Row>
        {isLoading && <Row><Spinner /><FieldDescription>Getting your addresses…</FieldDescription></Row>}
        {error && <FieldError>Couldn't load addresses. {(error as Error).message}</FieldError>}
        {data && (
          <PanelTable head={["Address", "Status", "Stats", ""]}>
            {data.addresses.length === 0 && <TableRow><TableCell colSpan={4}>No addresses yet.</TableCell></TableRow>}
            {data.addresses.map((a) => (
              <TableRow key={a.id}>
                <TableCell>{a.email}{providerNote(a) && <FieldDescription>{providerNote(a)}</FieldDescription>}</TableCell>
                <TableCell><StatusCell test={a.test} name={a.email} onError={() => setErrored(a)} /></TableCell>
                <TableCell><Button variant="outline" size="sm" onClick={() => setStats(a)}><RiBarChartLine /> Stats</Button></TableCell>
                <TableCell>
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" size="sm" disabled={!canTest} title={canTest ? undefined : "Add a domain under Email providers first"} onClick={() => setTesting(a)}><RiSendPlaneLine /> Send test</Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Remove ${a.email}`} onClick={() => setDel(a)}><RiCloseLine /></Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </PanelTable>
        )}
        {data && data.addresses.length > 0 && !canTest && <Row><FieldDescription>Add a domain under <Link to="/settings?tab=providers">Email providers</Link> to send a test.</FieldDescription></Row>}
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
              It leaves this list and has to be tested again if you add it back. Relays to it keep working.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={async () => { if (del) { try { await remove.mutateAsync(del.id); toast.success("Address removed"); } catch (e) { toast.error((e as Error).message); } setDel(null); } }}>Remove</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
