import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/page-header";
import { CategoriesTab } from "@/components/inbox/categories-tab";
import { ConnectTab } from "@/components/inbox/connect-tab";
import { RelaysTab } from "@/components/inbox/relays-tab";
import { RulesTab } from "@/components/inbox/rules-tab";
import { SettingsTab } from "@/components/inbox/settings-tab";
import { targetsOf } from "@/components/inbox/targets";
import { useGuide } from "@/components/tour";
import { api, MAIL_KEYS, useApiMutation, useBox, useRules } from "@/lib/api";
import type { SettingsTab as Tab } from "@/lib/scope";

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

  if (isLoading) return <div className="flex flex-col gap-4"><Skeleton className="h-8 w-48" /><Skeleton className="h-72 w-full" /></div>;
  if (!box || !inbox) return <Empty><EmptyHeader><EmptyTitle>There is no inbox here yet.</EmptyTitle></EmptyHeader></Empty>;

  const active = inbox.status === "active";
  const targets = targetsOf(inbox, box.destinations);
  const counts: Partial<Record<Tab, number>> = { rules: rules.length, relays: targets.length, categories: box.categories.length };
  const go = (next: Tab) => setParams(next === "connect" ? {} : { tab: next }, { replace: true });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Inbox settings"
        badge={<Badge variant={active ? "secondary" : "outline"}>{active ? "Receiving" : "Paused"}</Badge>}
        actions={<Button variant="outline" data-tour="inbox-actions" disabled={pause.isPending} onClick={async () => { try { await pause.mutateAsync(active ? "paused" : "active"); toast.success(active ? "Paused. New posts are turned away." : "Receiving again"); } catch (e) { toast.error((e as Error).message); } }}>{active ? "Pause inbox" : "Resume"}</Button>}
      />

      <Tabs value={tab} onValueChange={(v) => go(v as Tab)}>
        <div className="overflow-x-auto"><TabsList variant="line" data-tour="inbox-tabs">
          {TABS.map(([v, label]) => (
            <TabsTrigger key={v} value={v} data-tour={`tab-${v}`}>
              {label}{!!counts[v] && <Badge variant="secondary">{counts[v]}</Badge>}
            </TabsTrigger>
          ))}
        </TabsList></div>
        <TabsContent value="connect"><div className="flex flex-col gap-4"><ConnectTab inbox={inbox} sources={box.sources} categories={box.categories} rules={rules} keys={box.keys} /></div></TabsContent>
        <TabsContent value="rules"><div className="flex flex-col gap-4"><RulesTab inbox={inbox} rules={rules} targets={targets} sources={box.sources} categories={box.categories} onTab={go} /></div></TabsContent>
        <TabsContent value="relays"><div className="flex flex-col gap-4"><RelaysTab inbox={inbox} targets={targets} rules={rules} /></div></TabsContent>
        <TabsContent value="categories"><div className="flex flex-col gap-4"><CategoriesTab inbox={inbox} categories={box.categories} rules={rules} /></div></TabsContent>
        <TabsContent value="settings"><div className="flex flex-col gap-4"><SettingsTab inbox={inbox} /></div></TabsContent>
      </Tabs>
    </div>
  );
}
