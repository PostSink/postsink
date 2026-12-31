import { useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldDescription, FieldError, FieldGroup } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/page-header";
import { About, Panel, Row } from "@/components/settings-panel";
import { CloudflareProvider, EmailDestinations } from "@/components/email-setup";
import { ResendConnect } from "@/components/resend-connect";
import { StorageCard } from "@/components/storage-card";
import { AgentKeys } from "@/components/agent-keys";
import { ExportPanel } from "@/components/export-card";
import { api, countLabel, useInboxTotals, useInstanceSoon, useSession } from "@/lib/api";
import { useUiExtension } from "@/lib/extension";
import { keptText, sizeText } from "@/lib/limits";
import { safeReturn } from "@/lib/nav";
import { useSignOut } from "@/lib/session";
import type { InstanceInfo, PlanUsage } from "@shared/types";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---- profile and sign-in ---------------------------------------------------------------------

function Profile({ plan, everywhere }: { plan?: string; everywhere: boolean }) {
  const { data: session } = useSession();
  const signOut = useSignOut();
  const extension = useUiExtension();
  const Methods = extension?.SignInMethods;
  const Delete = extension?.DeleteAccount;
  return (
    <>
      <Panel>
        <Row>
          <Avatar size="lg"><AvatarFallback>{(session?.email ?? "PS").slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>
          <About title={session?.email}>{plan && `${capital(plan)} plan`}</About>
          <Button variant="outline" onClick={signOut}>Sign out</Button>
        </Row>
        {everywhere && <SignOutEverywhere />}
      </Panel>
      {Methods && <Methods />}
      {Delete && <Delete />}
    </>
  );
}

/** For a lost phone or a shared computer: every other device has to sign in again. */
function SignOutEverywhere() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!window.confirm("Sign out on every other device? This one stays signed in. Agent keys stop working.")) return;
    setBusy(true);
    try {
      await api("/sign-out-everywhere", { method: "POST", body: {} });
      toast.success("Signed out everywhere else.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row>
      <About title="Sign out everywhere">Every other phone and browser that is signed in has to sign in again, and agent keys stop working.</About>
      <Button variant="outline" onClick={run} disabled={busy}>{busy && <Spinner />}Sign out others</Button>
    </Row>
  );
}

/** One owner: how they get into this instance. */
function Access({ instance }: { instance: InstanceInfo }) {
  if (instance.auth_mode === "access") {
    return (
      <Panel>
        <Row>
          <About title="Cloudflare Access">This dashboard is protected by Cloudflare Access, so password sign-in is turned off.</About>
          <Badge variant="secondary">In use</Badge>
        </Row>
      </Panel>
    );
  }
  const secret = ({
    set: ["Set on your Worker. It also signs you in, so you can't be locked out.", "Set", "secondary"],
    ignored: ["It is shorter than 12 characters or looks like a placeholder, so it isn't used.", "Not used", "destructive"],
    none: ["Add it on your Worker and it signs you in too, so you can't be locked out.", "Not set", "outline"],
  } as const)[instance.admin_password ?? "none"];
  return (
    <Panel>
      <Row>
        <About title="Password">To change it, sign out and choose “Forgot password?” on the sign-in page.</About>
        <Badge variant="secondary">In use</Badge>
      </Row>
      {instance.sign_out_everywhere && <SignOutEverywhere />}
      <Row>
        <About title={<><code>ADMIN_PASSWORD</code> secret</>}>{secret[0]}</About>
        <Badge variant={secret[2]}>{secret[1]}</Badge>
      </Row>
      <Row>
        <About title="Single sign-on">Put the dashboard behind Cloudflare Access and password sign-in turns off.</About>
        <Button asChild variant="outline"><a href="https://github.com/PostSink/postsink#gate-the-dashboard-with-zero-trust" target="_blank" rel="noreferrer">Read how</a></Button>
      </Row>
    </Panel>
  );
}

// ---- usage -----------------------------------------------------------------------------------

/** When something last arrived: the time today, otherwise the day. */
function when(ms: number | null): string {
  if (!ms) return "Never";
  const day = (d: Date) => d.toDateString();
  const at = new Date(ms);
  if (day(at) === day(new Date())) return at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (day(at) === day(new Date(Date.now() - 86_400_000))) return "Yesterday";
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** Past the allowance, while the service holds messages for later: how many it holds, and how many more it will. */
function overText(usage: PlanUsage): string | null {
  const { messages_used: used, messages_limit: limit, messages_cutoff: cutoff, messages_held: held = 0 } = usage;
  if (limit === null || cutoff == null || (!held && used < limit)) return null;
  const left = Math.max(0, cutoff - used - held);
  const kept = `${held.toLocaleString("en-US")} ${held === 1 ? "post has" : "posts have"} arrived since. ${held === 1 ? "It is" : "They are"} kept, out of sight and not relayed, until the allowance starts again or you upgrade, and count toward that month.`;
  return left
    ? `You've used this month's posts. ${held ? kept : "New ones are kept for you, out of sight, until the allowance starts again or you upgrade."} ${left.toLocaleString("en-US")} more can be kept, then new ones are turned away.`
    : `You've used this month's posts. ${kept} New ones are turned away until then.`;
}

function Usage({ usage, inboxes: count, maxBytes }: { usage: PlanUsage; inboxes: number; maxBytes: number }) {
  const inboxes = useInboxTotals().data?.inboxes ?? [];
  const sum = (of: (s: (typeof inboxes)[number]["stats"]) => number) => inboxes.reduce((n, i) => n + of(i.stats), 0);
  const last = Math.max(0, ...inboxes.map((i) => i.stats.last_at ?? 0));
  const limit = usage.messages_limit;
  const share = limit ? Math.min(1, usage.messages_used / limit) : 0;
  // The service says when this account's allowance starts again. Without that, the first of next month is the best guess.
  const now = new Date();
  const next = new Date(usage.resets_at ?? Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  const full = usage.inboxes_limit !== null && count >= usage.inboxes_limit;
  const figures: [string, string, string?][] = [
    ["Categories", usage.inboxes_limit === null ? `${count}, no limit` : `${count} of ${usage.inboxes_limit}`, full ? "All in use" : undefined],
    ["Posts kept for", keptText(usage.retention_limit_days)],
    ["Largest post", sizeText(maxBytes)],
  ];
  return (
    <>
      <Card>
        <CardHeader><CardDescription>Posts this month</CardDescription><CardTitle className="text-2xl font-semibold tabular-nums">{usage.messages_used.toLocaleString("en-US")}{limit !== null && ` of ${limit.toLocaleString("en-US")}`}</CardTitle><CardAction><Badge variant="outline">Starts again {next} (UTC)</Badge></CardAction></CardHeader>
        <CardContent><FieldGroup>
          {limit !== null && <Progress value={share * 100} aria-label={`${Math.round(share * 100)} percent used`} />}
          {overText(usage) && <FieldError>{overText(usage)}</FieldError>}
          <FieldDescription>{limit === null ? "No limit." : "Spam is counted apart, up to the same number."}</FieldDescription>
          <Table><TableBody>{figures.map(([name, value, note]) => <TableRow key={name}><TableHead scope="row">{name}</TableHead><TableCell>{value}{note && <> <Badge variant="destructive">{note}</Badge></>}</TableCell></TableRow>)}</TableBody></Table>
        </FieldGroup></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>What's in your inbox now</CardTitle></CardHeader>
        <CardContent><Table><TableBody>
          {([["Posts", sum((s) => s.total ?? 0).toLocaleString("en-US")], ["Spam", countLabel(sum((s) => s.spam)) || "0"], ["Relay failed", countLabel(sum((s) => s.relay_failed)) || "0"], ["Last post", when(last || null)]] as const).map(([name, value]) => <TableRow key={name}><TableHead scope="row">{name}</TableHead><TableCell>{value}</TableCell></TableRow>)}
        </TableBody></Table></CardContent>
      </Card>
    </>
  );
}

// ---- the page --------------------------------------------------------------------------------

type Section = "account" | "plan" | "usage" | "storage" | "export" | "providers" | "destinations" | "agents";

interface Item { id: Section; label: string; note?: string; connected?: boolean }

const sectionPath = (id: Section) => (id === "account" ? "/settings" : `/settings?tab=${id}`);

/** What a section's tab says besides its name: whether a connector is on, or what its plan says about it. */
const noteOf = (item: Item) => (item.connected === undefined ? item.note : item.connected ? "On" : "Off");

export default function SettingsPage() {
  const { data } = useInstanceSoon();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const extension = useUiExtension();
  const returnTo = safeReturn(params.get("return"));
  const i = data?.instance;
  if (!i) return <Skeleton className="h-96 w-full" />;

  const accounts = i.auth_mode === "accounts";
  const usage = i.usage;
  const Plan = usage ? extension?.Plan : undefined;
  const Destinations = extension?.EmailDestinations;
  const managed = i.email.managed;

  const items: Item[] = [
    { id: "account", label: accounts ? "Profile and sign-in" : "Dashboard access" },
    ...(Plan ? [{ id: "plan", label: "Plan and billing", note: i.read_only ? undefined : capital(usage!.name) } as Item] : []),
    ...(usage ? [{ id: "usage", label: "Usage" } as Item] : []),
    ...(accounts ? [] : [{ id: "storage", label: "Storage" } as Item]),
    { id: "export", label: "Data export", note: i.export_refused ? extension?.paidNote : undefined },
    // With accounts email goes through the service's own relay: there is nothing to set up, only addresses to verify.
    ...(managed ? [] : [{ id: "providers", label: "Email providers", connected: i.cloudflare.configured || i.resend.configured } as Item]),
    { id: "destinations", label: "Email destinations", note: managed && i.refused?.email && !i.read_only ? extension?.paidNote : undefined },
    { id: "agents", label: "AI agents" },
  ];
  // Coming back from paying lands on the plan. A section that doesn't exist here (or an old link) shows the first one.
  const asked = params.get("tab") ?? (params.has("billing") ? "plan" : "account");
  const section = items.find((item) => item.id === asked)?.id ?? "account";

  const heads: Record<Section, [string, string]> = {
    account: accounts ? ["Profile and sign-in", "Who you are here and how you get in."] : ["Dashboard access", "How you get into this PostSink."],
    plan: ["Plan and billing", "What you pay for, and where your receipts are."],
    usage: ["Usage", `What you have used of your ${capital(usage?.name ?? "")} plan.`],
    storage: ["Storage", "Where large posts are kept."],
    export: ["Data export", "Download your posts to keep, or to open in a spreadsheet."],
    providers: ["Email providers", "What email copies are sent with. Add the domains each one sends from and test them; optional."],
    destinations: ["Email destinations", managed ? "The addresses email copies are sent to. Verify an address with a code to use it." : "The addresses email copies are sent to. Test each one with a provider."],
    agents: ["AI agents", "Let an AI agent, such as Claude Code, set up your inbox: its sources, categories, rules and relays."],
  };
  const [title, lead] = heads[section];

  const body: Record<Section, () => ReactNode> = {
    account: () => <>{accounts ? <Profile plan={i.read_only ? undefined : usage?.name} everywhere={i.sign_out_everywhere} /> : <Access instance={i} />}</>,
    plan: () => Plan && <Plan usage={usage!} inboxes={i.inboxes} maxBytes={i.storage.max_message_bytes} />,
    usage: () => <Usage usage={usage!} inboxes={i.inboxes} maxBytes={i.storage.max_message_bytes} />,
    storage: () => <StorageCard storage={i.storage} />,
    export: () => <ExportPanel refused={i.export_refused} />,
    providers: () => <><CloudflareProvider /><ResendConnect returnTo={returnTo} /></>,
    destinations: () => (managed ? (Destinations ? <Destinations /> : null) : <EmailDestinations />),
    agents: () => <AgentKeys base={i.base_url} />,
  };

  return (
    <Tabs value={section} onValueChange={(id) => navigate(sectionPath(id as Section), { replace: true })}>
      <div className="overflow-x-auto">
        <TabsList variant="line" aria-label="Settings">
          {items.map((item) => <TabsTrigger key={item.id} value={item.id}>{item.label}{noteOf(item) && <Badge variant="secondary">{noteOf(item)}</Badge>}</TabsTrigger>)}
        </TabsList>
      </div>
      <TabsContent value={section}>
        <div className="flex flex-col gap-4">
          <PageHeader title={title} description={lead} />
          {body[section]()}
        </div>
      </TabsContent>
    </Tabs>
  );
}
