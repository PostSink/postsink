// Where each message went, worked out from its relay jobs for the API. (Messages stored before version 11 recorded this
// on the message itself; a job, from a retry by hand, takes precedence over that.)

import type { Delivery, DestinationType, MessageRecord } from "../shared/types";

export interface Job {
  relay_id: string; type: string; name: string; state: "pending" | "sent" | "failed" | "held";
  next_attempt_at: number | null; error_code: string | null; error: string | null;
}

/** SQL for a message's relay jobs, oldest first, as JSON: read with the message, not in a query of their own. */
export const jobsSql = (m: string) =>
  `(SELECT json_group_array(json_object('relay_id', relay_id, 'type', type, 'name', name, 'state', state, 'next_attempt_at', next_attempt_at, 'error_code', error_code, 'error', error))
    FROM (SELECT * FROM relay_jobs j WHERE j.message_id = ${m}.id ORDER BY j.rowid))`;

export type RelayFields = Pick<MessageRecord, "forward_status" | "forward_to" | "forward_held" | "forward_error_code" | "forward_error_message" | "forward_retry_at" | "deliveries">;

export function withJobs(recorded: RelayFields, jobs: Job[] = []): RelayFields {
  const out: RelayFields = { ...recorded, deliveries: [...recorded.deliveries], forward_retry_at: null };
  for (const j of jobs) {
    const retryAt = j.state === "failed" ? j.next_attempt_at : null;
    if (j.type === "email") {
      out.forward_status = j.state === "sent" || j.state === "failed" ? j.state : null;
      out.forward_to = j.state === "held" ? [] : j.name.split(", ");
      out.forward_held = j.state === "held";
      out.forward_error_code = j.state === "failed" ? (j.error_code ?? "relay_failed") : null;
      out.forward_error_message = j.state === "failed" ? j.error : null;
      out.forward_retry_at = retryAt;
      continue;
    }
    const entry: Delivery = {
      relay_id: j.relay_id, type: j.type as DestinationType, name: j.name, status: j.state,
      ...(j.state === "failed" && j.error ? { error: j.error } : {}), ...(retryAt ? { retry_at: retryAt } : {}),
    };
    const at = out.deliveries.findIndex((d) => (d.relay_id ? d.relay_id === j.relay_id : d.type === entry.type && d.name === entry.name));
    if (at < 0) out.deliveries.push(entry); else out.deliveries[at] = entry;
  }
  return out;
}

/** SQL for how a message's email relay stands: its job if it has one, else what was recorded on the message. */
export const emailStateSql = (m: string) => `COALESCE((SELECT state FROM relay_jobs j WHERE j.message_id = ${m}.id AND j.relay_id = 'email'), ${m}.forward_status)`;

/**
 * SQL for whether any relay of a message is failing now: the email, a destination's job, or (for a message from before
 * jobs, never retried) what was recorded on it.
 */
export const relayFailedSql = (m: string) =>
  `(IFNULL(${emailStateSql(m)}, '') = 'failed'
    OR EXISTS (SELECT 1 FROM relay_jobs j WHERE j.message_id = ${m}.id AND j.relay_id <> 'email' AND j.state = 'failed')
    OR (instr(${m}.deliveries, '"status":"failed"') > 0 AND NOT EXISTS (SELECT 1 FROM relay_jobs j WHERE j.message_id = ${m}.id AND j.relay_id <> 'email')))`;
