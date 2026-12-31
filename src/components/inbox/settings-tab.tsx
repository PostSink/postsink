import { useState } from "react";
import { toast } from "sonner";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CopyButton } from "@/components/copy-button";
import { ExportRow } from "@/components/export-card";
import { About, Panel, Row } from "@/components/settings-panel";
import { api, MAIL_KEYS, useApiMutation, useInstance } from "@/lib/api";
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
    <form onSubmit={save} className="flex flex-col gap-4">
      <Panel>
        <Row orientation="responsive">
          <About title="Days to keep posts">{limit ? `Your plan keeps up to ${limit} days.` : "Older posts are deleted for good. 0 keeps them forever."}</About>
          <Input type="number" min={0} aria-label="Days" placeholder={String(limit ?? instance?.default_retention_days ?? 0)} value={d.retention} onChange={(e) => setEdits((x) => ({ ...x, retention: e.target.value }))} />
        </Row>
        <Row orientation="responsive">
          <About title="Reply-to field">The field that holds the sender's email. Replying to a relayed email goes there.</About>
          <Input aria-label="Reply-to field" value={d.reply} onChange={(e) => setEdits((x) => ({ ...x, reply: e.target.value }))} />
        </Row>
        <Row>
          <About title="Inbox ID">For the API. <code>{inboxAddress(inbox)}</code></About>
          <CopyButton value={inboxAddress(inbox)} label="inbox ID" size="sm" />
        </Row>
        <ExportRow refused={instance?.export_refused} />
      </Panel>
      {dirty && (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setEdits({})}>Discard</Button>
          <Button type="submit" disabled={patch.isPending}>{patch.isPending && <Spinner />}Save changes</Button>
        </div>
      )}
      <p className="text-sm text-muted-foreground">Flood limits are set for each source, under Connect.</p>
    </form>
  );
}
