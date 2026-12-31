import { parseJson } from "@shared/message-view";
import type { MessageRecord } from "@shared/types";

/** What a message arrived as. Nothing about who sent it: an inbox takes JSON, form data or plain text, and that is all it can tell. */
export type Format = "json" | "form" | "text";
export const FORMAT_LABEL: Record<Format, string> = { json: "JSON", form: "Form data", text: "Plain text" };

/** The format a message was posted as. Messages stored before it was recorded are told by their shape. */
export function formatOf(m: Pick<MessageRecord, "content_type" | "payload" | "inbox_kind">): Format {
  if (m.content_type === "json" || m.content_type === "form" || m.content_type === "text") return m.content_type;
  if (m.payload.length === 1 && m.payload[0][0] === "text") return "text";
  return m.inbox_kind === "form" ? "form" : "json";
}

/** A JSON body, with its structure back. (Nested values are stored as JSON text.) */
export const jsonEntries = (m: Pick<MessageRecord, "payload">): [string, unknown][] => m.payload.map(([k, v]) => [k, parseJson(v) ?? v]);

const shown = (v: unknown) => (v === null ? "null" : String(v)).replace(/\s+/g, " ").trim();

/**
 * The second line of a list row, from the message's format alone: a JSON body's first plain fields, a form's first
 * fields, a text's lines. Words, never a blob of JSON, and never a guess at what the sender meant.
 */
export function previewOf(m: MessageRecord, max = 160): string {
  const format = formatOf(m);
  let line: string;
  if (format === "text") {
    line = m.payload.map(([, v]) => v).join("\n").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(" · ");
  } else if (format === "form") {
    line = m.payload.slice(0, 4).map(([k, v]) => `${k}: ${shown(v)}`).join(" · ");
  } else {
    const data = jsonEntries(m);
    const plain = data.filter(([, v]) => v === null || typeof v !== "object");
    line = plain.length ? plain.slice(0, 3).map(([k, v]) => `${k}: ${shown(v)}`).join(" · ") : `${data.length} ${data.length === 1 ? "key" : "keys"}`;
  }
  return line.slice(0, max);
}

/** Everywhere a message actually got to: the email addresses, then the chat / push destinations by name. */
export function forwardedTo(m: MessageRecord): string[] {
  return [...(m.forward_status === "sent" ? m.forward_to : []), ...m.deliveries.filter((d) => d.status === "sent").map((d) => d.name)];
}

/** What a post is headed with. The source's name in brackets, which the relayed email's subject starts with, is what its icon says already. */
export const titleOf = (m: Pick<MessageRecord, "subject" | "inbox_name">): string => {
  const subject = m.subject.trim();
  const tag = m.inbox_name ? `[${m.inbox_name}] ` : "";
  return tag && subject.startsWith(tag) ? subject.slice(tag.length) : subject;
};

/** Gmail-style: time today, "Mon 3" this week, otherwise the date. */
export function listTime(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const days = (now.getTime() - ms) / 86400_000;
  if (days < 6) return d.toLocaleDateString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }).replace(",", "");
  return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
}

export const fullTime = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
