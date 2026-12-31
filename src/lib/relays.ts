// Where one message went, as the relay drawer lists it: the email copy and each destination of its inbox, with how each stands.

import { fmtTime } from "@/lib/api";
import { RELAY_NAMES } from "@/components/inbox/targets";
import { emailRecipients } from "@shared/targets";
import type { DeliveryLog, Destination, DestinationType, Inbox, MessageRecord } from "@shared/types";

/** `none`: it hasn't been sent there. `held`: the relay's rules didn't match. `paused`: switched off for the inbox. */
export type RelayState = "sent" | "failed" | "held" | "pending" | "none" | "paused";

export interface RelayRow {
  key: string;
  /** What the replay endpoint calls it; null for a destination that has since been removed. */
  id: string | null;
  kind: DestinationType | "email";
  name: string;
  to: string;
  state: RelayState;
  /** One line on how it stands: the answer it got, how many tries, when the next is due. */
  line: string;
  /** Every try, oldest first. */
  tries: DeliveryLog[];
  /** Whether it can be sent now, from here. */
  canSend: boolean;
  /** Why it can't be sent by hand on this plan (webhook replay), when that is so. */
  refused?: string;
}

const REASONS: Record<number, string> = {
  200: "OK", 201: "Created", 202: "Accepted", 204: "No Content", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
  408: "Request Timeout", 410: "Gone", 422: "Unprocessable", 429: "Too Many Requests", 500: "Internal Server Error", 502: "Bad Gateway",
  503: "Service Unavailable", 504: "Gateway Timeout",
};
export const answer = (l: { success: boolean; status_code: number | null }) =>
  l.status_code ? `${l.status_code} ${REASONS[l.status_code] ?? ""}`.trim() : l.success ? "Sent" : "Failed";

const tries = (n: number) => `${n} ${n === 1 ? "try" : "tries"}`;

/**
 * `managed`: email goes out through the service's own relay, so a category has no sender address of its own. `replayRefused`: why
 * the plan doesn't send a webhook again by hand (the replay endpoint refuses it), so those rows offer no button.
 */
export function relaysOf(m: MessageRecord, inbox: Inbox | undefined, destinations: Destination[], log: DeliveryLog[], managed = false, replayRefused?: string): RelayRow[] {
  const triesOf = (key: string) => log.filter((l) => (l.target_id ?? "email") === key).reverse();
  const rows: RelayRow[] = [];
  const sendable = m.status === "received" && !m.trashed;

  const emailTo = inbox ? emailRecipients(inbox) : [];
  const emailTries = triesOf("email");
  const emailReady = emailTo.length > 0 && (managed || !!inbox?.sender_email);
  if (emailReady || emailTries.length) {
    const failed = m.forward_status === "failed";
    const state: RelayState = m.forward_status === "sent" ? "sent" : failed ? "failed" : m.forward_held ? "held" : "none";
    const last = emailTries[emailTries.length - 1];
    const line = state === "sent" ? `Sent to ${(m.forward_to.length ? m.forward_to : emailTo).join(", ")}${last ? ` · ${fmtTime(last.created_at)}` : ""}`
      : state === "failed" ? `${m.forward_error_code ?? "Failed"}${emailTries.length ? ` · ${tries(emailTries.length)}` : ""}${m.forward_retry_at ? ` · next try ${fmtTime(m.forward_retry_at)}` : ""}`
      : state === "held" ? "Held back by a rule: no rule matched this message."
      : "Not sent yet.";
    rows.push({ key: "email", id: "email", kind: "email", name: "Email", to: emailTo.join(", ") || m.forward_to.join(", "), state, line, tries: emailTries, canSend: sendable && emailReady });
  }

  for (const d of destinations) {
    const mine = triesOf(d.id);
    const last = mine[mine.length - 1];
    const delivery = m.deliveries.find((x) => x.relay_id === d.id);
    const state: RelayState = delivery ? delivery.status : last ? (last.success ? "sent" : "failed") : d.enabled ? "none" : "paused";
    const line = state === "sent" ? `${last ? answer(last) : "Sent"}${last ? ` · ${fmtTime(last.created_at)}` : ""}`
      : state === "failed" ? `${last ? answer(last) : (delivery?.error ?? "Failed")}${mine.length ? ` · ${tries(mine.length)}` : ""}${delivery?.retry_at ? ` · next try ${fmtTime(delivery.retry_at)}` : ""}`
      : state === "held" ? "Held back by a rule: no rule matched this message."
      : state === "pending" ? "Being sent."
      : state === "paused" ? "Turned off for this category."
      : "Not sent yet.";
    const refused = d.type === "webhook" ? replayRefused : undefined;
    rows.push({ key: d.id, id: d.id, kind: d.type, name: d.name.toLowerCase() === RELAY_NAMES[d.type].toLowerCase() ? d.name : `${RELAY_NAMES[d.type]} · ${d.name}`, to: d.summary, state, line, tries: mine, canSend: sendable && d.enabled && !refused, ...(refused ? { refused } : {}) });
  }

  // A destination that was removed after it got this message still shows what it got.
  for (const l of log) {
    const key = l.target_id ?? "email";
    if (rows.some((r) => r.key === key)) continue;
    const mine = triesOf(key);
    const last = mine[mine.length - 1];
    rows.push({ key, id: null, kind: l.type, name: `${l.name} (removed)`, to: "", state: last.success ? "sent" : "failed", line: `${answer(last)} · ${fmtTime(last.created_at)}`, tries: mine, canSend: false });
  }
  return rows;
}

/** "2 delivered · 1 failed · 1 not sent", or "" with no relays. */
export function summaryOf(rows: RelayRow[]): string {
  const count = (...s: RelayState[]) => rows.filter((r) => s.includes(r.state)).length;
  return [[count("sent"), "delivered"], [count("failed"), "failed"], [count("pending"), "sending"], [count("none", "held"), "not sent"], [count("paused"), "paused"]]
    .filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(" · ");
}
