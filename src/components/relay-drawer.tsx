import { useState } from "react";
import { AlertTriangle, BellRing, Check, Clock, Loader2, Mail, PauseCircle, RotateCw, Send, Webhook } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/inbox/drawer";
import { api, fmtTime, MAIL_KEYS, useApiMutation, useInstance } from "@/lib/api";
import { answer, relaysOf, summaryOf, type RelayRow, type RelayState } from "@/lib/relays";
import { cn } from "@/lib/utils";
import type { DeliveryLog, Destination, Inbox, MessageRecord } from "@shared/types";

const STATE: Record<RelayState, { label: string; chip: string; Icon: typeof Check }> = {
  sent: { label: "Delivered", chip: "border-ok/40 text-ok", Icon: Check },
  failed: { label: "Failed", chip: "border-destructive/40 text-destructive", Icon: AlertTriangle },
  held: { label: "Not sent", chip: "text-muted-foreground", Icon: Clock },
  none: { label: "Not sent", chip: "text-muted-foreground", Icon: Clock },
  pending: { label: "Sending", chip: "text-muted-foreground", Icon: Loader2 },
  paused: { label: "Paused", chip: "text-muted-foreground", Icon: PauseCircle },
};
const KIND_ICON = { email: Mail, webhook: Webhook } as Record<string, typeof Mail>;

interface SendResult { name: string; success: boolean; status_code: number | null; error?: string }

/** Every relay of this message's inbox, how each one went, and a way to send to one of them or all of them now. */
export function RelayDrawer({ open, onClose, m, inbox, destinations, log }: { open: boolean; onClose: () => void; m: MessageRecord; inbox?: Inbox; destinations: Destination[]; log: DeliveryLog[] }) {
  const instance = useInstance().data?.instance;
  const managed = !!instance?.email.managed;
  const rows = relaysOf(m, inbox, destinations, log, managed, instance?.refused?.replay);
  const [busy, setBusy] = useState<string | null>(null);
  // What a relay answered the last time it was sent to from here, kept under it (a plan that leaves a relay out says so here too).
  const [problems, setProblems] = useState<Record<string, string>>({});
  const send = useApiMutation((target_id: string) => api<{ results: SendResult[] }>(`/messages/${m.id}/replay`, { method: "POST", body: { target_id } }), [...MAIL_KEYS, ["inbox", m.inbox_id]]);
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
      open={open} onClose={onClose} title="Relays"
      footer={<p className="text-xs text-muted-foreground">A failed relay is retried at once, after 5 minutes and after 30 more. Sending from here sends again whatever its rules say.</p>}
    >
      <div className="-mt-2 space-y-4">
        <p className="truncate font-mono text-xs text-muted-foreground">{m.inbox_name} · {m.id}</p>
        {rows.length === 0 ? (
          <p className="rounded-[14px] border bg-card px-4 py-6 text-center text-sm text-muted-foreground">This category has no relays. Add one in the category's Relays tab.</p>
        ) : (
          <>
            {chips && <p className="text-sm text-muted-foreground" aria-live="polite">{chips}</p>}
            {inTrash && <p className="rounded-xl border bg-muted/50 px-3.5 py-2.5 text-sm text-muted-foreground">This message is in Trash. Restore it to send it again.</p>}
            <div>
              <Button className="h-11 w-full" disabled={inTrash || working || todo === 0} onClick={() => void sendAll()}>
                {working ? <Loader2 className="animate-spin" /> : <Send />} Send to all {todo} {todo === 1 ? "relay" : "relays"}
              </Button>
              <p className="mt-1.5 text-xs text-muted-foreground">Sends to every active relay now, even where a rule didn't match.</p>
            </div>
            <ul className="space-y-3" aria-label="Relays">
              {rows.map((r) => {
                const s = STATE[r.state];
                const Icon = KIND_ICON[r.kind] ?? BellRing;
                const label = r.state === "failed" ? "Retry now" : r.state === "sent" ? "Send again" : "Send now";
                return (
                  <li key={r.key} className="rounded-[14px] border bg-card p-3.5 shadow-card">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-[10px] bg-muted text-muted-foreground"><Icon className="size-4.5" /></span>
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold [overflow-wrap:anywhere]">{r.name}</p>
                        {r.to && <p className="truncate text-xs text-muted-foreground" title={r.to}>{r.to}</p>}
                      </div>
                      <span className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs font-medium", s.chip)}><s.Icon className={cn("size-3", r.state === "pending" && "animate-spin")} />{s.label}</span>
                    </div>
                    <p className={cn("mt-2 text-[13px] [overflow-wrap:anywhere]", r.state === "failed" ? "text-destructive" : "text-muted-foreground")}>{r.line}</p>
                    {problems[r.key] && <p role="alert" className="mt-1 text-[13px] text-destructive [overflow-wrap:anywhere]">{problems[r.key]}</p>}
                    {r.tries.length > 0 && (
                      <details className="mt-2 text-[13px]">
                        <summary className="cursor-pointer text-muted-foreground select-none">{r.tries.length} {r.tries.length === 1 ? "attempt" : "attempts"}</summary>
                        <ul className="mt-1.5 space-y-1.5 border-l pl-3">
                          {r.tries.map((l) => (
                            <li key={l.id}>
                              <span className={cn("font-mono text-xs", l.success ? "text-ok" : "text-destructive")}>{l.success ? "✓" : "✕"} {answer(l)}</span>
                              <span className="text-xs text-muted-foreground"> · {l.attempt_type === "replay" ? "sent by hand" : "sent automatically"} · {fmtTime(l.created_at)}</span>
                              {!l.success && l.response_snippet && <p className="line-clamp-3 font-mono text-xs break-all text-muted-foreground">{l.response_snippet}</p>}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {r.refused && <p className="mt-2 text-[13px] text-muted-foreground">{r.refused} It is still retried automatically.</p>}
                    {r.id && !r.refused && (
                      <Button variant="outline" className="mt-3 h-11 w-full" disabled={!r.canSend || inTrash || working} onClick={() => void sendOne(r)}>
                        {busy === r.key ? <Loader2 className="animate-spin" /> : r.state === "paused" ? <PauseCircle /> : <RotateCw />}
                        {r.state === "paused" ? "Paused" : label}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Drawer>
  );
}
