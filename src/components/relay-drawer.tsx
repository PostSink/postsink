import { useState } from "react";
import { RiAlertLine, RiCheckLine, RiLoaderLine, RiMailLine, RiNotificationLine, RiPauseCircleLine, RiRestartLine, RiSendPlaneLine, RiTimeLine, RiWebhookLine } from "@remixicon/react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/inbox/drawer";
import { api, fmtTime, MAIL_KEYS, useApiMutation, useInstance } from "@/lib/api";
import { answer, relaysOf, summaryOf, type RelayRow, type RelayState } from "@/lib/relays";
import type { DeliveryLog, Destination, Inbox, MessageRecord } from "@shared/types";

const STATE: Record<RelayState, { label: string; chip: "secondary" | "destructive" | "outline"; Icon: typeof RiCheckLine }> = {
  sent: { label: "Delivered", chip: "secondary", Icon: RiCheckLine },
  failed: { label: "Failed", chip: "destructive", Icon: RiAlertLine },
  held: { label: "Not sent", chip: "outline", Icon: RiTimeLine },
  none: { label: "Not sent", chip: "outline", Icon: RiTimeLine },
  pending: { label: "Sending", chip: "outline", Icon: RiLoaderLine },
  paused: { label: "Paused", chip: "outline", Icon: RiPauseCircleLine },
};
const KIND_ICON = { email: RiMailLine, webhook: RiWebhookLine } as Record<string, typeof RiMailLine>;

interface SendResult { name: string; success: boolean; status_code: number | null; error?: string }

/** Every relay of this message's inbox, how each one went, and a way to send to one of them or all of them now. */
export function RelayDrawer({ open, onClose, m, inbox, destinations, log }: { open: boolean; onClose: () => void; m: MessageRecord; inbox?: Inbox; destinations: Destination[]; log: DeliveryLog[] }) {
  const instance = useInstance().data?.instance;
  const managed = !!instance?.email.managed;
  const rows = relaysOf(m, inbox, destinations, log, managed, instance?.refused?.replay);
  const [busy, setBusy] = useState<string | null>(null);
  // What a relay answered the last time it was sent to from here, kept under it (a plan that leaves a relay out says so here too).
  const [problems, setProblems] = useState<Record<string, string>>({});
  const send = useApiMutation((target_id: string) => api<{ results: SendResult[] }>(`/messages/${m.id}/replay`, { method: "POST", body: { target_id } }), MAIL_KEYS);
  const inTrash = m.trashed;

  const one = async (r: RelayRow): Promise<boolean> => {
    setBusy(r.key);
    try {
      const [res] = (await send.mutateAsync(r.id!)).results;
      setProblems((p) => { const n = { ...p }; if (res.success) delete n[r.key]; else n[r.key] = res.error ?? answer(res); return n; });
      return res.success;
    } catch (e) {
      setProblems((p) => ({ ...p, [r.key]: (e as Error).message }));
      return false;
    } finally { setBusy(null); }
  };
  const sendOne = async (r: RelayRow) => { if (await one(r)) toast.success(`Sent to ${r.name}`); else toast.error(`${r.name} didn't take it`); };
  // One at a time, so a relay that answers slowly doesn't hold up the others being counted.
  const sendAll = async () => {
    const todo = rows.filter((r) => r.id && r.canSend);
    let sent = 0;
    for (const r of todo) if (await one(r)) sent++;
    if (sent === todo.length) toast.success(`Sent to ${todo.length} ${todo.length === 1 ? "relay" : "relays"}`);
    else toast.error(`${todo.length - sent} of ${todo.length} didn't take it`);
  };
  const todo = rows.filter((r) => r.id && r.canSend).length;
  const working = busy !== null;
  const chips = summaryOf(rows);

  return (
    <Drawer
      open={open} onClose={onClose} title="Relays" about={m.inbox_name}
      footer={<FieldDescription>A failed relay is retried at once, after 5 minutes and after 30 more. Sending from here sends again whatever its rules say.</FieldDescription>}
    >
      {rows.length === 0 ? <FieldDescription>There are no relays. Add one under Inbox settings, Relays.</FieldDescription> : (
        <>
          {inTrash && <Alert><AlertTitle>This post is in Trash</AlertTitle><AlertDescription>Restore it to send it again.</AlertDescription></Alert>}
          <Field>
            <Button disabled={inTrash || working || todo === 0} onClick={() => void sendAll()}>{working ? <Spinner /> : <RiSendPlaneLine />}Send to all {todo} {todo === 1 ? "relay" : "relays"}</Button>
            <FieldDescription aria-live="polite">{chips ? `${chips}. ` : ""}Sends to every active relay now, even where a rule didn't match.</FieldDescription>
          </Field>
          <ItemGroup aria-label="Relays">
            {rows.map((r) => {
              const s = STATE[r.state];
              const Icon = KIND_ICON[r.kind] ?? RiNotificationLine;
              const label = r.state === "failed" ? "Retry now" : r.state === "sent" ? "Send again" : "Send now";
              return (
                <Item key={r.key} role="listitem" variant="outline">
                  <ItemMedia variant="icon"><Icon /></ItemMedia>
                  <ItemContent><ItemTitle>{r.name}</ItemTitle>{r.to && <ItemDescription>{r.to}</ItemDescription>}</ItemContent>
                  <ItemActions><Badge variant={s.chip}>{r.state === "pending" ? <Spinner /> : <s.Icon />}{s.label}</Badge></ItemActions>
                  <ItemFooter>
                    <div className="grid w-full gap-2 text-muted-foreground [overflow-wrap:anywhere]">
                      <p>{r.line}</p>
                      {problems[r.key] && <FieldError>{problems[r.key]}</FieldError>}
                      {r.tries.length > 0 && (
                        <details>
                          <summary className="cursor-pointer">{r.tries.length} {r.tries.length === 1 ? "attempt" : "attempts"}</summary>
                          <ul className="list-disc pl-4">
                            {r.tries.map((l) => <li key={l.id}>{l.success ? "✓" : "✕"} {answer(l)} · {l.attempt_type === "replay" ? "sent by hand" : "sent automatically"} · {fmtTime(l.created_at)}{!l.success && l.response_snippet && <p className="line-clamp-3 font-mono text-xs">{l.response_snippet}</p>}</li>)}
                          </ul>
                        </details>
                      )}
                      {r.refused && <p>{r.refused} It is still retried automatically.</p>}
                      {r.id && !r.refused && (
                        <Button variant="outline" disabled={!r.canSend || inTrash || working} onClick={() => void sendOne(r)}>
                          {busy === r.key ? <Spinner /> : r.state === "paused" ? <RiPauseCircleLine /> : <RiRestartLine />}{r.state === "paused" ? "Paused" : label}
                        </Button>
                      )}
                    </div>
                  </ItemFooter>
                </Item>
              );
            })}
          </ItemGroup>
        </>
      )}
    </Drawer>
  );
}
