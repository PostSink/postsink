import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CopyButton } from "@/components/copy-button";
import { ExportRow } from "@/components/export-card";
import { type Draft } from "@/components/inbox-form";
import { About, Panel, Row, settingsButton, settingsField } from "@/components/settings-panel";
import { useInstance } from "@/lib/api";
import { KINDS } from "@/lib/kinds";
import { cn } from "@/lib/utils";
import { inboxAddress, type Inbox, type InboxKind } from "@shared/types";

export function Labelled({ label, help, children }: { label: string; help?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 font-medium">{label}
      {children}
      {help && <span className="text-[13px] font-normal text-muted-foreground">{help}</span>}
    </label>
  );
}

export const columns = "grid items-start gap-4 max-sm:grid-cols-1 sm:grid-cols-3";

export function SettingsTab({ inbox, d, set, onDelete }: { inbox: Inbox; d: Draft; set: (patch: Partial<Draft>) => void; onDelete: () => void }) {
  const instance = useInstance().data?.instance;
  const limit = instance?.usage?.retention_limit_days;
  return (
    <>
      <Panel>
        <Row><About heading title="General" /></Row>
        <Row className={columns}>
          <Labelled label="Name"><Input className={settingsField} value={d.name} onChange={(e) => set({ name: e.target.value })} /></Labelled>
          <Labelled label="What is it for?">
            <Select value={d.kind} onValueChange={(v) => set({ kind: v as InboxKind })}>
              <SelectTrigger className={cn(settingsField, "h-11! w-full")}><SelectValue /></SelectTrigger>
              <SelectContent>{KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.title}</SelectItem>)}</SelectContent>
            </Select>
          </Labelled>
          <Labelled label="Description"><Input className={settingsField} placeholder="Optional" value={d.description} onChange={(e) => set({ description: e.target.value })} /></Labelled>
        </Row>
        <Row>
          <div className="min-w-0"><span className="font-semibold">Category ID</span> <code className="text-[13px] break-all text-muted-foreground">{inboxAddress(inbox)}</code></div>
          <CopyButton value={inboxAddress(inbox)} label="Category ID" size="sm" />
        </Row>
        {inbox.short && (
          <Row>
            <div className="min-w-0"><span className="font-semibold">Full ID</span> <code className="text-[13px] break-all text-muted-foreground">{inbox.slug}</code><p className="text-[13px] text-muted-foreground">Works in the address just like the Category ID.</p></div>
            <CopyButton value={inbox.slug} label="Full ID" size="sm" />
          </Row>
        )}
      </Panel>

      <Panel>
        <Row><About heading title="Retention" /></Row>
        <Row className={columns}>
          <Labelled label="Keep messages for (days)" help={`${limit ? `Your plan keeps up to ${limit}.` : "0 keeps them forever."} Messages in Trash are deleted for good after 30 days.`}><Input className={settingsField} type="number" min={0} placeholder="Account default" value={d.retention_days} onChange={(e) => set({ retention_days: e.target.value })} /></Labelled>
        </Row>
      </Panel>

      <Panel>
        <Row><About heading title="Flood limit">Turns away anyone sending too much, too fast. Not part of rules.</About></Row>
        <Row className={cn(columns, "items-end max-sm:grid-cols-2 max-sm:[&>label:last-child]:col-span-2")}>
          <Labelled label={d.mode === "browser" ? "Messages per visitor" : "Messages per key"}><Input className={settingsField} type="number" min={1} value={d.rate_limit_max} onChange={(e) => set({ rate_limit_max: e.target.value })} /></Labelled>
          <Labelled label="Within (seconds)"><Input className={settingsField} type="number" min={10} value={d.rate_limit_window} onChange={(e) => set({ rate_limit_window: e.target.value })} /></Labelled>
          <Labelled label="Daily cap (0 = none)"><Input className={settingsField} type="number" min={0} value={d.daily_limit} onChange={(e) => set({ daily_limit: e.target.value })} /></Labelled>
        </Row>
      </Panel>

      <Panel>
        <ExportRow inboxId={inbox.id} inboxName={inbox.name} refused={instance?.export_refused} />
        <Row>
          <About heading title={<span className="text-destructive">Delete category</span>} className="flex-[1_1_18rem]">Removes the category, its keys, its rules and every message in it.</About>
          <Button variant="outline" className={cn(settingsButton, "text-destructive hover:text-destructive")} onClick={onDelete}>Delete category</Button>
        </Row>
      </Panel>
    </>
  );
}
