import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/page-header";
import { settingsButton } from "@/components/settings-panel";
import { CategoriesTab } from "@/components/inbox/categories-tab";
import { ConnectTab } from "@/components/inbox/connect-tab";
import { RelaysTab } from "@/components/inbox/relays-tab";
import { RulesTab } from "@/components/inbox/rules-tab";
import { SettingsTab } from "@/components/inbox/settings-tab";
import { targetsOf } from "@/components/inbox/targets";
import { useGuide } from "@/components/tour";
import { api, MAIL_KEYS, useApiMutation, useBox, useRules } from "@/lib/api";
import type { SettingsTab as Tab } from "@/lib/scope";
import { cn } from "@/lib/utils";

const TABS: [Tab, string][] = [["connect", "Connect"], ["rules", "Rules"], ["relays", "Relays"], ["categories", "Categories"], ["settings", "Settings"]];
/** Earlier names of the Relays tab, still in links people have. */
const ALIASES: Record<string, Tab> = { relay: "relays", forwarding: "relays", email: "relays", forward: "relays" };

export default function InboxSettings() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab") ?? "connect";
  const tab: Tab = ALIASES[raw] ?? TABS.find(([v]) => v === raw)?.[0] ?? "connect";
  const { data: box, isLoading } = useBox();
  const inbox = box?.inbox;
  const rules = useRules(inbox?.id ?? "", !!inbox).data?.rules ?? [];
  useGuide("inbox", !!inbox);
  const pause = useApiMutation((status: "active" | "paused") => api(`/inboxes/${inbox!.id}`, { method: "PATCH", body: { status } }), MAIL_KEYS);

  if (isLoading) return <div className="space-y-4"><Skeleton className="h-7 w-48" /><Skeleton className="h-9" /><Skeleton className="h-72" /></div>;
  if (!box || !inbox) return <p className="py-10 text-center text-muted-foreground">There is no inbox here yet.</p>;

  const active = inbox.status === "active";
  const targets = targetsOf(inbox, box.destinations);
  const counts: Partial<Record<Tab, number>> = { rules: rules.length, relays: targets.length, categories: box.categories.length };
  const go = (next: Tab) => setParams(next === "connect" ? {} : { tab: next }, { replace: true });

  return (
    <div className="max-w-[1080px] space-y-4">
      <PageHeader
        beside
        title={<span className="flex flex-wrap items-center gap-2.5">Inbox settings
          <span className={cn("inline-flex h-5 items-center gap-1.5 rounded-md bg-muted px-1.5 text-xs font-medium tracking-normal", active ? "text-ok" : "text-muted-foreground")}><span className={cn("size-1.5 rounded-full", active ? "bg-ok" : "bg-muted-foreground")} />{active ? "Receiving" : "Paused"}</span></span>}
        actions={<Button variant="outline" className={settingsButton} data-tour="inbox-actions" disabled={pause.isPending} onClick={async () => { try { await pause.mutateAsync(active ? "paused" : "active"); toast.success(active ? "Paused. New posts are turned away." : "Receiving again"); } catch (e) { toast.error((e as Error).message); } }}>{active ? "Pause inbox" : "Resume"}</Button>}
      />

      <Tabs value={tab} onValueChange={(v) => go(v as Tab)} className="gap-5">
        <TabsList variant="line" data-tour="inbox-tabs" className="h-9! w-full justify-start gap-4 overflow-x-auto overflow-y-hidden border-b p-0 max-md:h-11! max-md:gap-0">
          {TABS.map(([v, label]) => (
            <TabsTrigger key={v} value={v} data-tour={`tab-${v}`} className="h-full! flex-none gap-1.5 px-0.5 after:bg-primary group-data-horizontal/tabs:after:bottom-0 max-md:px-2.5">
              {label}{!!counts[v] && <span className="text-xs font-normal text-muted-foreground tabular-nums">{counts[v]}</span>}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="connect" className="space-y-7"><ConnectTab inbox={inbox} sources={box.sources} categories={box.categories} rules={rules} keys={box.keys} /></TabsContent>
        <TabsContent value="rules" className="space-y-4"><RulesTab inbox={inbox} rules={rules} targets={targets} sources={box.sources} categories={box.categories} onTab={go} /></TabsContent>
        <TabsContent value="relays" className="space-y-4"><RelaysTab inbox={inbox} targets={targets} rules={rules} /></TabsContent>
        <TabsContent value="categories"><CategoriesTab inbox={inbox} categories={box.categories} rules={rules} /></TabsContent>
        <TabsContent value="settings"><SettingsTab inbox={inbox} /></TabsContent>
      </Tabs>
    </div>
  );
}
