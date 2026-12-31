import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ChevronDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { About, Panel, PanelTable, Row, settingsButton, settingsField, Title } from "@/components/settings-panel";
import { CloudflareProvider, EmailDestinations } from "@/components/email-setup";
import { ResendConnect } from "@/components/resend-connect";
import { StorageCard } from "@/components/storage-card";
import { ExportPanel } from "@/components/export-card";
import { Identicon } from "@/components/identicon";
import { useTween } from "@/hooks/use-tween";
import { api, countLabel, useApiMutation, useInboxTotals, useInboxes, useInstanceSoon, useSession } from "@/lib/api";
import { useUiExtension } from "@/lib/extension";
import { keptText, sizeText } from "@/lib/limits";
import { safeReturn } from "@/lib/nav";
import { useSignOut } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { InstanceInfo, PlanUsage } from "@shared/types";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const daysText = (n: number) => (n === 0 ? "Forever" : `${n} ${n === 1 ? "day" : "days"}`);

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
            <div className="text-lg font-semibold break-all">{session?.email}</div>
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
        <About title={<><code className="font-mono text-[13px]">ADMIN_PASSWORD</code> secret</>} className="flex-[1_1_18rem]">{secret[0]}</About>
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
  const kept = `${held.toLocaleString("en-US")} ${held === 1 ? "message has" : "messages have"} arrived since. ${held === 1 ? "It is" : "They are"} kept, out of sight and not relayed, until the allowance starts again or you upgrade, and count toward that month.`;
  return left
    ? `You've used this month's messages. ${held ? kept : "New ones are kept for you, out of sight, until the allowance starts again or you upgrade."} ${left.toLocaleString("en-US")} more can be kept, then new ones are turned away.`
    : `You've used this month's messages. ${kept} New ones are turned away until then.`;
}

function Usage({ usage, inboxes: count, maxBytes }: { usage: PlanUsage; inboxes: number; maxBytes: number }) {
  const { data } = useInboxTotals();
  const used = useTween(usage.messages_used);
  const limit = usage.messages_limit;
  const share = limit ? Math.min(1, usage.messages_used / limit) : 0;
  // The service says when this account's allowance starts again. Without that, the first of next month is the best guess.
  const now = new Date();
  const next = new Date(usage.resets_at ?? Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  const full = usage.inboxes_limit !== null && count >= usage.inboxes_limit;
  const figures: [string, string, string?][] = [
    ["Categories", usage.inboxes_limit === null ? `${count}, no limit` : `${count} of ${usage.inboxes_limit}`, full ? "All in use" : undefined],
    ["Messages kept for", keptText(usage.retention_limit_days)],
    ["Largest message", sizeText(maxBytes)],
  ];
  return (
    <>
      <Panel>
        <div className="px-6 py-[22px]">
          <div className="flex flex-wrap justify-between gap-2"><Title>Messages this month</Title><span className="text-muted-foreground">Starts again {next} (UTC)</span></div>
          <p className="mt-2.5 mb-3"><span className="text-[42px] font-extrabold tracking-[-0.04em] tabular-nums">{used.toLocaleString("en-US")}</span> <span className="text-base text-muted-foreground">{limit === null ? "messages, no limit" : `of ${limit.toLocaleString("en-US")}`}</span></p>
          {limit !== null && (
            <>
              <div role="img" aria-label={`${Math.round(share * 100)} percent used`} className="h-3.5 overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full transition-[width] duration-800 ease-fluid starting:w-0!", share >= 1 ? "bg-destructive" : "bg-primary")} style={{ width: `${usage.messages_used ? Math.max(1.5, share * 100) : 0}%` }} />
              </div>
              {overText(usage) && <p className="mt-2.5 text-[13px] text-destructive">{overText(usage)}</p>}
              <p className="mt-2.5 text-[13px] text-muted-foreground">Spam is counted apart, up to the same number.</p>
            </>
          )}
        </div>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] max-sm:grid-cols-[repeat(3,auto)] max-sm:justify-between max-sm:gap-x-2 max-sm:px-6">
          {figures.map(([name, value, note]) => (
            <div key={name} className="px-6 py-[18px] max-sm:px-0 max-sm:py-3.5">
              <dt className="text-muted-foreground max-sm:text-xs">{name}</dt>
              <dd className="text-[22px] font-bold max-sm:text-lg">{value}</dd>
              {note && <dd className="text-[13px] text-destructive">{note}</dd>}
            </div>
          ))}
        </dl>
      </Panel>
      <Panel>
        <Row><Title>What's in each category now</Title></Row>
        <PanelTable className="max-sm:[&_tbody_tr]:grid-cols-[repeat(4,auto)] max-sm:[&_tbody_tr]:justify-between max-sm:[&_tbody_tr]:gap-x-2" head={[["Category", "34%"], ["Messages", "18%"], ["Spam", "14%"], ["Relay failed", "16%"], ["Last message", "18%"]]}>
          {data?.inboxes.map((i) => (
            <tr key={i.id}>
              <th scope="row">{i.name}</th>
              <td data-label="Messages">{(i.stats.total ?? 0).toLocaleString("en-US")}</td>
              <td data-label="Spam">{countLabel(i.stats.spam)}</td>
              <td data-label="Relay failed" className={cn(i.stats.relay_failed > 0 && "text-destructive")}>{countLabel(i.stats.relay_failed)}</td>
              <td data-label="Last message">{when(i.stats.last_at)}</td>
            </tr>
          ))}
          {data?.inboxes.length === 0 && <tr><td colSpan={5} className="text-muted-foreground">No categories yet.</td></tr>}
        </PanelTable>
      </Panel>
    </>
  );
}

// ---- inbox defaults --------------------------------------------------------------------------

/** How long messages are kept: a slider up to what a plan allows, otherwise any number of days. */
function Retention({ days, max }: { days: number; max: number | null }) {
  const [value, setValue] = useState(String(days));
  const [saved, setSaved] = useState(false);
  useEffect(() => setValue(String(days)), [days]);
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(false), 1800); return () => clearTimeout(t); }, [saved]);
  const save = useApiMutation((d: number) => api("/settings", { method: "PUT", body: { default_retention_days: d } }), [["instance"]]);
  const n = Number(value);
  const valid = value.trim() !== "" && Number.isInteger(n) && n >= (max ? 1 : 0) && n <= (max ?? 3650);
  const change = (v: string) => { setValue(v); setSaved(false); };
  const lit = saved || n !== days;
  return (
    <Panel>
      <Row>
        <About heading title="Keep messages for" className="flex-[1_1_18rem]">Older messages are deleted. {max ? `Your plan allows up to ${max} days.` : "Use 0 to keep them forever."}</About>
        <output className="text-[30px] font-extrabold tracking-[-0.03em] tabular-nums">{valid ? daysText(n) : "–"}</output>
      </Row>
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (!valid || n === days) return;
        try { await save.mutateAsync(n); setSaved(true); } catch (err) { toast.error((err as Error).message); }
      }}>
        <Row>
          {max ? (
            <input type="range" min={1} max={max} value={n} onChange={(e) => change(e.target.value)} aria-label="Keep messages for, in days" className="h-11 flex-[1_1_17rem] accent-primary" />
          ) : (
            <label className="flex items-center gap-2.5">
              <Input type="number" min={0} max={3650} value={value} onChange={(e) => change(e.target.value)} aria-label="Keep messages for, in days" className={cn(settingsField, "w-28")} />
              days
            </label>
          )}
          <Button type="submit" variant={lit ? "default" : "secondary"} className={cn(settingsButton, "min-w-30 max-sm:w-full")} disabled={!saved && (!valid || save.isPending || n === days)}>
            {save.isPending && <Loader2 className="animate-spin" />}<span key={String(saved)} className="rise">{saved ? "Saved" : "Save"}</span>
          </Button>
        </Row>
      </form>
    </Panel>
  );
}

function Defaults({ instance }: { instance: InstanceInfo }) {
  const { data } = useInboxes();
  const max = instance.usage?.retention_limit_days ?? null;
  const fallback = instance.default_retention_days;
  return (
    <>
      <Retention days={fallback} max={max} />
      <Panel>
        <Row><About heading title="What each category does">A category can override the default in its own settings.</About></Row>
        <PanelTable head={[["Category", "40%"], ["Keeps messages", "30%"], ["Set by", "30%"]]}>
          {data?.inboxes.map((i) => (
            <tr key={i.id}>
              <th scope="row"><Link to={`/categories/${i.id}`} className="rounded-sm hover:text-primary">{i.name}</Link></th>
              {/* A plan's limit applies over whatever an inbox says. */}
              <td data-label="Keeps messages">{daysText(i.retention_days === null ? fallback : max ? Math.min(i.retention_days || max, max) : i.retention_days)}</td>
              <td data-label="Set by">{i.retention_days === null ? "Default" : "Its own setting"}</td>
            </tr>
          ))}
          {data?.inboxes.length === 0 && <tr><td colSpan={3} className="text-muted-foreground">No categories yet.</td></tr>}
        </PanelTable>
      </Panel>
      {instance.auth_mode !== "accounts" && <StorageCard storage={instance.storage} />}
      <p className="text-muted-foreground">Spam filters, keys and relays to Discord, Slack, Telegram, ntfy or your own server are set on each category.</p>
    </>
  );
}

// ---- the page --------------------------------------------------------------------------------

type Section = "account" | "plan" | "usage" | "defaults" | "export" | "providers" | "destinations";

interface Item { id: Section; label: string; note?: string; connected?: boolean }

const sectionPath = (id: Section) => (id === "account" ? "/settings" : `/settings?tab=${id}`);

/** What sits after a section's name: whether a connector is on, or what its plan says about it. */
function SectionNote({ item }: { item: Item }) {
  if (!item.note && item.connected === undefined) return null;
  return (
    <span className="flex items-center gap-[5px] text-[11.5px] font-medium text-muted-foreground">
      {item.connected !== undefined && <span className={cn("size-[7px] rounded-full", item.connected ? "bg-ok" : "bg-border")} />}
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
          <DropdownMenuTrigger aria-label="Settings section" className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-xl border bg-card px-3.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:border-primary">
            <span className="min-w-0 truncate"><span className="text-muted-foreground">Settings · </span>{here?.label}</span>
            <ChevronDown className="size-[18px] shrink-0" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="rounded-xl p-1.5">
            {groups.map(([name, items]) => (
              <DropdownMenuGroup key={name}>
                <DropdownMenuLabel className="px-2.5 pt-2 text-xs font-semibold">{name}</DropdownMenuLabel>
                {items.map((item) => (
                  <DropdownMenuItem key={item.id} asChild className={cn("min-h-11 justify-between rounded-[10px] px-2.5", item.id === current && "bg-muted font-semibold")}>
                    <Link to={sectionPath(item.id)} replace aria-current={item.id === current ? "page" : undefined}><span>{item.label}</span><SectionNote item={item} /></Link>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <nav aria-label="Settings" className="hidden w-60 shrink-0 flex-col gap-[22px] border-r px-3.5 py-[22px] @[720px]:flex">
        <h2 className="px-2.5 text-xl font-bold tracking-[-0.02em]">Settings</h2>
        {groups.map(([name, items]) => (
          <div key={name} role="group" aria-label={name} className="flex shrink-0 flex-col gap-0.5">
            <div aria-hidden className="px-2.5 pb-1.5 text-xs font-semibold text-muted-foreground">{name}</div>
            {items.map((item) => (
              <Link key={item.id} to={sectionPath(item.id)} replace aria-current={item.id === current ? "page" : undefined}
                className={cn("flex min-h-11 items-center justify-between gap-2 rounded-[10px] px-2.5 whitespace-nowrap outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50", item.id === current && "bg-muted font-semibold")}>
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
    ["All categories", [
      { id: "defaults", label: "Category defaults" },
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

  const heads: Record<Section, [string, string, string]> = {
    account: accounts ? ["Just you", "Profile and sign-in", "Who you are here and how you get in."] : ["This instance", "Dashboard access", "How you get into this PostSink."],
    plan: ["Your account", "Plan and billing", "What you pay for, and where your receipts are."],
    usage: ["Your account", "Usage", `What you have used of your ${capital(usage?.name ?? "")} plan.`],
    defaults: ["Every category", "Category defaults", "Applies to every category unless one says otherwise."],
    export: ["Every category", "Data export", "Download your messages to keep, or to open in a spreadsheet."],
    providers: ["Shared by all categories", "Email providers", "What email copies are sent with. Add the domains each one sends from and test them; optional."],
    destinations: ["Shared by all categories", "Email destinations", managed ? "The addresses email copies are sent to. Verify an address with a code to use it." : "The addresses email copies are sent to. Test each one with a provider."],
  };
  const [scope, title, lead] = heads[section];

  const body: Record<Section, () => ReactNode> = {
    account: () => <>{accounts ? <Profile plan={i.read_only ? undefined : usage?.name} everywhere={i.sign_out_everywhere} /> : <Access instance={i} />}</>,
    plan: () => Plan && <Plan usage={usage!} inboxes={i.inboxes} maxBytes={i.storage.max_message_bytes} />,
    usage: () => <Usage usage={usage!} inboxes={i.inboxes} maxBytes={i.storage.max_message_bytes} />,
    defaults: () => <Defaults instance={i} />,
    export: () => <ExportPanel refused={i.export_refused} />,
    providers: () => <><CloudflareProvider /><ResendConnect returnTo={returnTo} /></>,
    destinations: () => (managed ? (Destinations ? <Destinations /> : null) : <EmailDestinations />),
  };

  return (
    <div className="@container flex-1 text-sm">
      <div className="flex h-full flex-col @[720px]:flex-row">
        <SectionNav groups={groups} current={section} />
        <div className="min-w-0 flex-1 px-4 pt-5 pb-10 @[720px]:px-10 @[720px]:pt-7 @[720px]:pb-14">
          <div key={section} className={cn("flex flex-col gap-5 leading-normal", section === "providers" || section === "destinations" ? "max-w-[1080px]" : "max-w-[990px]")}>
            <header className="rise flex flex-col gap-1.5">
              <span className="self-start rounded-full bg-tint px-2.5 py-0.5 text-xs font-semibold">{scope}</span>
              <h1 className="text-[28px] leading-tight font-bold tracking-[-0.025em]">{title}</h1>
              <p className="text-[15px] text-muted-foreground">{lead}</p>
            </header>
            {body[section]()}
          </div>
        </div>
      </div>
    </div>
  );
}
