import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ChevronDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { About, Panel, Row, settingsButton, Title } from "@/components/settings-panel";
import { CloudflareProvider, EmailDestinations } from "@/components/email-setup";
import { ResendConnect } from "@/components/resend-connect";
import { StorageCard } from "@/components/storage-card";
import { ExportPanel } from "@/components/export-card";
import { Identicon } from "@/components/identicon";
import { useTween } from "@/hooks/use-tween";
import { api, countLabel, useInboxTotals, useInstanceSoon, useSession } from "@/lib/api";
import { useUiExtension } from "@/lib/extension";
import { keptText, sizeText } from "@/lib/limits";
import { safeReturn } from "@/lib/nav";
import { useSignOut } from "@/lib/session";
import { cn } from "@/lib/utils";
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
        <Row className="justify-start">
          <Identicon seed={session?.email ?? window.location.host} className="size-16" />
          <div className="min-w-48 flex-1">
            <div className="font-semibold break-all">{session?.email}</div>
            {plan && <div className="text-muted-foreground">{capital(plan)} plan</div>}
          </div>
          <Button variant="outline" className={cn(settingsButton, "max-sm:w-full")} onClick={signOut}>Sign out</Button>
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
    if (!window.confirm("Sign out on every other device? This one stays signed in.")) return;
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
      <About title="Sign out everywhere" className="flex-[1_1_18rem]">Every other phone and browser that is signed in has to sign in again.</About>
      <Button variant="outline" className={settingsButton} onClick={run} disabled={busy}>{busy && <Loader2 className="animate-spin" />}Sign out others</Button>
    </Row>
  );
}

/** One owner: how they get into this instance. */
function Access({ instance }: { instance: InstanceInfo }) {
  const state = "font-semibold";
  if (instance.auth_mode === "access") {
    return (
      <Panel>
        <Row>
          <About heading title="Cloudflare Access" className="flex-[1_1_18rem]">This dashboard is protected by Cloudflare Access, so password sign-in is turned off.</About>
          <span className={cn(state, "text-ok")}>In use</span>
        </Row>
      </Panel>
    );
  }
  const secret = {
    set: ["Set on your Worker. It also signs you in, so you can't be locked out.", "Set", "text-ok"],
    ignored: ["It is shorter than 12 characters or looks like a placeholder, so it isn't used.", "Not used", "text-destructive"],
    none: ["Add it on your Worker and it signs you in too, so you can't be locked out.", "Not set", "text-muted-foreground"],
  }[instance.admin_password ?? "none"];
  return (
    <Panel>
      <Row>
        <About heading title="Password" className="flex-[1_1_18rem]">To change it, sign out and choose “Forgot password?” on the sign-in page.</About>
        <span className={cn(state, "text-ok")}>In use</span>
      </Row>
      {instance.sign_out_everywhere && <SignOutEverywhere />}
      <Row>
        <About title={<><code className="font-mono text-xs">ADMIN_PASSWORD</code> secret</>} className="flex-[1_1_18rem]">{secret[0]}</About>
        <span className={cn(state, secret[2])}>{secret[1]}</span>
      </Row>
      <Row>
        <About title="Single sign-on" className="flex-[1_1_18rem]">Put the dashboard behind Cloudflare Access and password sign-in turns off.</About>
        <Button asChild variant="outline" className={settingsButton}><a href="https://github.com/PostSink/postsink#gate-the-dashboard-with-zero-trust" target="_blank" rel="noreferrer">Read how</a></Button>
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
  const used = useTween(usage.messages_used);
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
      <Panel>
        <div className="px-4 py-3.5">
          <div className="flex flex-wrap justify-between gap-2"><Title>Posts this month</Title><span className="text-muted-foreground">Starts again {next} (UTC)</span></div>
          <p className="mt-1.5 mb-2.5"><span className="text-2xl font-semibold tracking-[-0.02em] tabular-nums">{used.toLocaleString("en-US")}</span> <span className="text-muted-foreground">{limit === null ? "posts, no limit" : `of ${limit.toLocaleString("en-US")}`}</span></p>
          {limit !== null && (
            <>
              <div role="img" aria-label={`${Math.round(share * 100)} percent used`} className="h-2 overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full transition-[width] duration-800 ease-fluid starting:w-0!", share >= 1 ? "bg-destructive" : "bg-primary")} style={{ width: `${usage.messages_used ? Math.max(1.5, share * 100) : 0}%` }} />
              </div>
              {overText(usage) && <p className="mt-2.5 text-xs text-destructive">{overText(usage)}</p>}
              <p className="mt-2.5 text-xs text-muted-foreground">Spam is counted apart, up to the same number.</p>
            </>
          )}
        </div>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] max-sm:grid-cols-[repeat(3,auto)] max-sm:justify-between max-sm:gap-x-2 max-sm:px-4">
          {figures.map(([name, value, note]) => (
            <div key={name} className="px-4 py-2.5 max-sm:px-0">
              <dt className="text-xs text-muted-foreground">{name}</dt>
              <dd className="font-semibold">{value}</dd>
              {note && <dd className="text-xs text-destructive">{note}</dd>}
            </div>
          ))}
        </dl>
      </Panel>
      <Panel>
        <Row><Title>What's in your inbox now</Title></Row>
        <dl className="grid grid-cols-4 gap-x-3 max-sm:grid-cols-2">
          {([["Posts", sum((s) => s.total ?? 0).toLocaleString("en-US")], ["Spam", countLabel(sum((s) => s.spam)) || "0"], ["Relay failed", countLabel(sum((s) => s.relay_failed)) || "0"], ["Last post", when(last || null)]] as const).map(([name, value]) => (
            <div key={name} className="px-4 py-2.5"><dt className="text-xs text-muted-foreground">{name}</dt><dd className="font-semibold tabular-nums">{value}</dd></div>
          ))}
        </dl>
      </Panel>
    </>
  );
}

// ---- the page --------------------------------------------------------------------------------

type Section = "account" | "plan" | "usage" | "storage" | "export" | "providers" | "destinations";

interface Item { id: Section; label: string; note?: string; connected?: boolean }

const sectionPath = (id: Section) => (id === "account" ? "/settings" : `/settings?tab=${id}`);

/** What sits after a section's name: whether a connector is on, or what its plan says about it. */
function SectionNote({ item }: { item: Item }) {
  if (!item.note && item.connected === undefined) return null;
  return (
    <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      {item.connected !== undefined && <span className={cn("size-1.5 rounded-full", item.connected ? "bg-ok" : "bg-border")} />}
      {item.connected !== undefined ? (item.connected ? "Connected" : "Off") : item.note}
    </span>
  );
}

/** The sections, grouped. A column beside the page where there is room, otherwise one box that opens onto the same list. */
function SectionNav({ groups, current }: { groups: [string, Item[]][]; current: Section }) {
  const here = groups.flatMap(([, items]) => items).find((item) => item.id === current);
  return (
    <>
      <div className="px-4 pt-4 @[720px]:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger aria-label="Settings section" className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg border bg-card px-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:border-primary">
            <span className="min-w-0 truncate"><span className="text-muted-foreground">Settings · </span>{here?.label}</span>
            <ChevronDown className="size-4 shrink-0" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="p-1">
            {groups.map(([name, items]) => (
              <DropdownMenuGroup key={name}>
                <DropdownMenuLabel className="px-2.5 pt-2 text-xs font-semibold">{name}</DropdownMenuLabel>
                {items.map((item) => (
                  <DropdownMenuItem key={item.id} asChild className={cn("min-h-11 justify-between px-2.5", item.id === current && "bg-muted font-semibold")}>
                    <Link to={sectionPath(item.id)} replace aria-current={item.id === current ? "page" : undefined}><span>{item.label}</span><SectionNote item={item} /></Link>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <nav aria-label="Settings" className="hidden w-52 shrink-0 flex-col gap-4 border-r px-2 py-6 @[720px]:flex">
        <h2 className="px-2.5 text-xl leading-7 font-semibold tracking-[-0.015em]">Settings</h2>
        {groups.map(([name, items]) => (
          <div key={name} role="group" aria-label={name} className="flex shrink-0 flex-col gap-0.5">
            <div aria-hidden className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">{name}</div>
            {items.map((item) => (
              <Link key={item.id} to={sectionPath(item.id)} replace aria-current={item.id === current ? "page" : undefined}
                className={cn("flex h-8 items-center justify-between gap-2 rounded-lg px-2.5 whitespace-nowrap outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50", item.id === current && "bg-muted font-semibold")}>
                <span>{item.label}</span>
                <SectionNote item={item} />
              </Link>
            ))}
          </div>
        ))}
      </nav>
    </>
  );
}

export default function SettingsPage() {
  const { data } = useInstanceSoon();
  const [params] = useSearchParams();
  const extension = useUiExtension();
  const returnTo = safeReturn(params.get("return"));
  const i = data?.instance;
  if (!i) return <div className="p-7"><Skeleton className="h-96" /></div>;

  const accounts = i.auth_mode === "accounts";
  const usage = i.usage;
  const Plan = usage ? extension?.Plan : undefined;
  const Destinations = extension?.EmailDestinations;
  const managed = i.email.managed;

  const groups: [string, Item[]][] = [
    ["Your account", [
      { id: "account", label: accounts ? "Profile and sign-in" : "Dashboard access" },
      ...(Plan ? [{ id: "plan", label: "Plan and billing", note: i.read_only ? undefined : capital(usage!.name) } as Item] : []),
      ...(usage ? [{ id: "usage", label: "Usage" } as Item] : []),
    ]],
    ["Data", [
      ...(accounts ? [] : [{ id: "storage", label: "Storage" } as Item]),
      { id: "export", label: "Data export", note: i.export_refused ? extension?.paidNote : undefined },
    ]],
    // With accounts email goes through the service's own relay: there is nothing to set up, only addresses to verify.
    ["Email", [
      ...(managed ? [] : [{ id: "providers", label: "Email providers", connected: i.cloudflare.configured || i.resend.configured } as Item]),
      { id: "destinations", label: "Email destinations", note: managed && i.refused?.email && !i.read_only ? extension?.paidNote : undefined },
    ]],
  ];
  // Coming back from paying lands on the plan. A section that doesn't exist here (or an old link) shows the first one.
  const asked = params.get("tab") ?? (params.has("billing") ? "plan" : "account");
  const section = groups.flatMap(([, items]) => items).find((item) => item.id === asked)?.id ?? "account";

  const heads: Record<Section, [string, string]> = {
    account: accounts ? ["Profile and sign-in", "Who you are here and how you get in."] : ["Dashboard access", "How you get into this PostSink."],
    plan: ["Plan and billing", "What you pay for, and where your receipts are."],
    usage: ["Usage", `What you have used of your ${capital(usage?.name ?? "")} plan.`],
    storage: ["Storage", "Where large posts are kept."],
    export: ["Data export", "Download your posts to keep, or to open in a spreadsheet."],
    providers: ["Email providers", "What email copies are sent with. Add the domains each one sends from and test them; optional."],
    destinations: ["Email destinations", managed ? "The addresses email copies are sent to. Verify an address with a code to use it." : "The addresses email copies are sent to. Test each one with a provider."],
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
  };

  return (
    <div className="@container flex-1 text-sm">
      <div className="flex h-full flex-col @[720px]:flex-row">
        <SectionNav groups={groups} current={section} />
        <div className="min-w-0 flex-1 px-4 pt-5 pb-10 @[720px]:px-8 @[720px]:pt-6 @[720px]:pb-10">
          <div key={section} className={cn("flex flex-col gap-5 leading-normal", section === "providers" || section === "destinations" ? "max-w-[1080px]" : "max-w-[990px]")}>
            <header className="rise flex flex-col gap-0.5">
              <h1 className="text-xl leading-7 font-semibold tracking-[-0.015em]">{title}</h1>
              <p className="text-muted-foreground">{lead}</p>
            </header>
            {body[section]()}
          </div>
        </div>
      </div>
    </div>
  );
}
