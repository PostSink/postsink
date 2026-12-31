import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ConnectPanel, type Fresh } from "@/components/connect-panel";
import { PageHeader } from "@/components/page-header";
import { settingsButton } from "@/components/settings-panel";
import { RulesTab } from "@/components/inbox/rules-tab";
import { RelaysTab } from "@/components/inbox/relays-tab";
import { SettingsTab } from "@/components/inbox/settings-tab";
import { targetsOf } from "@/components/inbox/targets";
import { useGuide } from "@/components/tour";
import { draftToBody, inboxToDraft, type Draft } from "@/components/inbox-form";
import { api, MAIL_KEYS, useApiMutation, useInbox, useInstance, useRules } from "@/lib/api";
import { kindMeta } from "@/lib/kinds";
import { cn } from "@/lib/utils";

const TABS = [["connect", "Connect"], ["rules", "Rules"], ["relays", "Relays"], ["settings", "Settings"]] as const;
/** Earlier names of the Relays tab, still in links people have. */
const ALIASES: Record<string, string> = { relay: "relays", forwarding: "relays", email: "relays", forward: "relays" };

/** What the Settings tab saves. Rules and relays save themselves, so none of theirs is sent from here. */
function editable(d: Draft) {
  const { name, description, kind, subject_template, reply_to_field, rate_limit_max, rate_limit_window, daily_limit, retention_days } = draftToBody(d);
  return { name, description, kind, subject_template, reply_to_field, rate_limit_max, rate_limit_window, daily_limit, retention_days };
}

export default function InboxSettings() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab") ?? "connect";
  const named = ALIASES[raw] ?? raw;
  const tab = TABS.some(([v]) => v === named) ? named : "connect";
  const { data, isLoading } = useInbox(id);
  const { data: ruleData } = useRules(id);
  const { data: instance } = useInstance();
  /** Only what has been changed here, so that something saved elsewhere on the page never undoes it. */
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [fresh, setFresh] = useState<Fresh>({ key: null, secret: null });
  useEffect(() => { setFresh({ key: null, secret: null }); setEdits({}); }, [id]); // never show one inbox's new key, or edits, on another

  const refresh = [["inbox", id], ...MAIL_KEYS, ["instance"]];
  const patch = useApiMutation((body: unknown) => api(`/inboxes/${id}`, { method: "PATCH", body }), refresh);
  const remove = useApiMutation(() => api(`/inboxes/${id}`, { method: "DELETE" }), refresh);

  const m = data?.inbox;
  useGuide("inbox", !!m);
  if (isLoading || !m) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-96" /></div>;

  const saved = inboxToDraft(m);
  const d = { ...saved, ...edits };
  const set = (p: Partial<Draft>) => setEdits((x) => ({ ...x, ...p }));
  const dirty = JSON.stringify(editable(d)) !== JSON.stringify(editable(saved));
  const baseUrl = instance?.instance.base_url ?? location.origin;
  const postBase = instance?.instance.post_base ?? `${baseUrl}/inbox`;
  const rules = ruleData?.rules ?? [];
  const targets = targetsOf(m, data!.destinations ?? []);
  const counts: Record<string, number> = { rules: rules.length + (m.mode === "browser" ? 1 : 0), relays: targets.length };

  const save = async () => {
    try {
      await patch.mutateAsync(editable(d));
      await qc.invalidateQueries({ queryKey: ["inbox", id] });
      setEdits({});
      toast.success("Saved");
    } catch (e) { toast.error((e as Error).message); }
  };
  const toggleStatus = async () => {
    try { await patch.mutateAsync({ status: m.status === "active" ? "paused" : "active" }); toast.success(m.status === "active" ? "Category paused" : "Category resumed"); }
    catch (e) { toast.error((e as Error).message); }
  };

  const quiet = cn(settingsButton, "px-3 font-medium text-muted-foreground max-sm:border-border max-sm:bg-card max-sm:px-1.5 max-sm:text-foreground");
  return (
    <div className="max-w-[1250px] space-y-5">
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2.5">{m.name}
          <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-normal"><span className={cn("size-[7px] rounded-full", m.status === "active" ? "bg-ok" : "bg-muted-foreground")} />{m.status === "active" ? "Active" : "Paused"}</span></span>}
        description={`${kindMeta(m.kind).title} category, receiving from ${m.mode === "browser" ? "the browser" : "services"}`}
        actions={<div data-tour="inbox-actions" className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2">
          <Button variant="ghost" className={quiet} onClick={toggleStatus} disabled={patch.isPending}>{m.status === "active" ? "Pause" : "Resume"}</Button>
          <Button asChild variant="outline" className={cn(settingsButton, "max-sm:px-1.5")}><Link to={`/mail/category/${id}`}>Open messages</Link></Button>
        </div>}
      />

      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v }, { replace: true })} className="gap-5">
        <TabsList variant="line" data-tour="inbox-tabs" className="h-11! w-full justify-start overflow-x-auto overflow-y-hidden border-b p-0">
          {TABS.map(([v, label]) => (
            <TabsTrigger key={v} value={v} data-tour={`tab-${v}`} className="h-11! flex-none gap-2 px-3.5 after:bg-primary max-sm:flex-auto max-sm:gap-1.5 max-sm:px-1.5 group-data-horizontal/tabs:after:bottom-0 data-active:font-semibold">
              {label}
              {counts[v] > 0 && <span className="min-w-5 rounded-full bg-muted px-1.5 text-xs font-medium text-muted-foreground">{counts[v]}</span>}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="connect" className="space-y-5">
          <ConnectPanel key={m.id} inbox={m} keys={data!.keys} baseUrl={baseUrl} postBase={postBase} fresh={fresh} setFresh={(p) => setFresh((f) => ({ ...f, ...p }))} />
        </TabsContent>
        <TabsContent value="rules" className="space-y-5"><RulesTab key={m.id} inbox={m} rules={rules} targets={targets} onRelays={() => setParams({ tab: "relays" }, { replace: true })} /></TabsContent>
        <TabsContent value="relays" className="space-y-5"><RelaysTab key={m.id} inbox={m} targets={targets} rules={rules} d={d} set={set} /></TabsContent>
        <TabsContent value="settings" className="space-y-5"><SettingsTab key={m.id} inbox={m} d={d} set={set} onDelete={() => setConfirmDelete(true)} /></TabsContent>
      </Tabs>

      {dirty && (tab === "settings" || tab === "relays") && (
        <div className="rise sticky bottom-4 z-10 flex items-center justify-between gap-3 rounded-2xl border bg-card py-2.5 pr-2.5 pl-4 shadow-lg max-sm:flex-col max-sm:items-stretch max-sm:p-3">
          <span className="text-muted-foreground" role="status">You have unsaved changes.</span>
          <div className="flex gap-2 max-sm:grid max-sm:grid-cols-2">
            <Button variant="ghost" className={cn(settingsButton, "max-sm:border-border")} onClick={() => setEdits({})}>Discard</Button>
            <Button className={settingsButton} onClick={save} disabled={patch.isPending}>{patch.isPending && <Loader2 className="animate-spin" />}Save changes</Button>
          </div>
        </div>
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete “{m.name}”?</AlertDialogTitle><AlertDialogDescription>This deletes the category, its keys, its rules and all its messages. Forms posting to it will get a “not found”.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={async () => { await remove.mutateAsync(undefined as never); qc.removeQueries({ queryKey: ["inbox", id] }); toast.success("Category deleted"); navigate("/mail"); }}>Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
