import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CopyButton } from "@/components/copy-button";
import { ExportRow } from "@/components/export-card";
import { About, Panel, Row, settingsButton, settingsField } from "@/components/settings-panel";
import { api, MAIL_KEYS, useApiMutation, useInstance } from "@/lib/api";
import { cn } from "@/lib/utils";
import { inboxAddress, type Inbox } from "@shared/types";

export function SettingsTab({ inbox }: { inbox: Inbox }) {
  const instance = useInstance().data?.instance;
  const limit = instance?.usage?.retention_limit_days;
  const saved = { retention: inbox.retention_days === null ? "" : String(inbox.retention_days), reply: inbox.reply_to_field };
  const [edits, setEdits] = useState<Partial<typeof saved>>({});
  const d = { ...saved, ...edits };
  const dirty = d.retention !== saved.retention || d.reply !== saved.reply;
  const patch = useApiMutation((body: unknown) => api(`/inboxes/${inbox.id}`, { method: "PATCH", body }), [...MAIL_KEYS, ["instance"]]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await patch.mutateAsync({ retention_days: d.retention.trim() === "" ? null : Number(d.retention), reply_to_field: d.reply.trim() }); setEdits({}); toast.success("Saved"); } catch (err) { toast.error((err as Error).message); }
  };
  return (
    <form onSubmit={save} className="space-y-4">
      <Panel>
        <Row>
          <About title="Keep posts for" className="flex-[1_1_16rem]">{limit ? `Your plan keeps up to ${limit} days.` : "Older posts are deleted for good. 0 keeps them forever."}</About>
          <label className="flex items-center gap-2 text-muted-foreground"><Input type="number" min={0} aria-label="Days" placeholder={String(limit ?? instance?.default_retention_days ?? 0)} className={cn(settingsField, "w-24 text-foreground")} value={d.retention} onChange={(e) => setEdits((x) => ({ ...x, retention: e.target.value }))} />days</label>
        </Row>
        <Row>
          <About title="Reply-to field" className="flex-[1_1_16rem]">The field that holds the sender's email. Replying to a relayed email goes there.</About>
          <Input aria-label="Reply-to field" className={cn(settingsField, "w-40 font-mono text-xs max-sm:w-full")} value={d.reply} onChange={(e) => setEdits((x) => ({ ...x, reply: e.target.value }))} />
        </Row>
        <Row>
          <About title="Inbox ID" className="flex-[1_1_16rem]">For the API. <code className="break-all">{inboxAddress(inbox)}</code></About>
          <CopyButton value={inboxAddress(inbox)} label="inbox ID" size="sm" />
        </Row>
        <ExportRow refused={instance?.export_refused} />
      </Panel>
      {dirty && (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" className={settingsButton} onClick={() => setEdits({})}>Discard</Button>
          <Button type="submit" className={settingsButton} disabled={patch.isPending}>{patch.isPending && <Loader2 className="animate-spin" />}Save changes</Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Flood limits are set for each source, under Connect.</p>
    </form>
  );
}
