import type { Env } from "./env";
import type { ForwardProvider, Inbox } from "../shared/types";
import type { Fields } from "./payload";
import { cleanLine } from "./payload";
import { githubView } from "../shared/message-view";
import { isEmail } from "./filters";
import { sendViaResend } from "./resend-api";
import { DEFAULT_SUBJECT } from "./inboxes";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function renderSubject(template: string, inboxName: string, fields: Fields): string {
  const lookup = (key: string): string => {
    // `{{mapping}}` is what inboxes were called before they were inboxes; saved templates still use it.
    if (key === "inbox" || key === "mapping") return inboxName;
    return fields.find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1] ?? "";
  };
  const raw = template.replace(/\{\{\s*([\w.\- ]{1,64}?)\s*\}\}/g, (_, k: string) => cleanLine(lookup(k), 120));
  const line = cleanLine(raw, 200).replace(/\s+from\s*$/i, "");
  return line || `New submission: ${cleanLine(inboxName, 120)}`;
}

export interface Composed {
  subject: string;
  html: string;
  text: string;
  replyTo: string | null;
}

/**
 * A message as it is, before anyone decides how an email of it looks: what an extension's email relay is given. Where a message
 * is relayed decides its look (a Discord message, a webhook body, an email), so core hands over the data. `composed` is the same
 * message made into an email by core, which only a provider that has nothing of its own to make one with needs.
 */
export interface Submission {
  inbox: { id: string; name: string };
  /** The subject the account chose (its template filled in), or the sender's own headline for a webhook. */
  subject: string;
  fields: [string, string][];
  replyTo: string | null;
  origin: string | null;
  country: string | null;
  /** When it arrived (ms). */
  at: number;
  recordId: string;
  isTest: boolean;
  /** Where the message is in the dashboard; none for a test that isn't a stored message. */
  url: string | null;
}

export interface MailMeta {
  recordId: string;
  origin: string | null;
  country: string | null;
  at: number;
  isTest?: boolean;
  event?: string | null;
}

/** Webhooks usually send their own headline. With the default subject, use it instead of "New message from". */
export function subjectFor(inbox: Pick<Inbox, "subject_template" | "name">, fields: Fields, event?: string | null): string {
  if (inbox.subject_template === DEFAULT_SUBJECT) {
    // A GitHub event has no headline of its own, so it gets one: "Issue opened: #12 Crash on start".
    const own = fields.find(([k, v]) => /^(subject|title)$/i.test(k) && v.trim())?.[1] ?? (event?.startsWith("github:") ? githubView({ payload: fields, event }).title : undefined);
    if (own) return `[${cleanLine(inbox.name, 120)}] ${cleanLine(own, 160)}`;
  }
  return renderSubject(inbox.subject_template, inbox.name, fields);
}

export function composeSubmission(inbox: Inbox, fields: Fields, meta: MailMeta): Composed {
  let subject = subjectFor(inbox, fields, meta.event);
  if (meta.isTest) subject = `[Test] ${subject}`;
  const rt = inbox.reply_to_field
    ? fields.find(([k]) => k.toLowerCase() === inbox.reply_to_field.toLowerCase())?.[1] ?? ""
    : "";
  const replyTo = rt && isEmail(rt) ? rt : null;
  const when = new Date(meta.at).toUTCString();

  const rows = fields
    .map(
      ([k, v]) =>
        `<tr><td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;vertical-align:top;width:150px;color:#6b7280;font-size:13px;font-weight:600">${escapeHtml(k)}</td>` +
        `<td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;vertical-align:top;font-size:14px;color:#111827;white-space:pre-wrap;word-break:break-word">${escapeHtml(v)}</td></tr>`,
    )
    .join("");
  const footerBits = [
    `Category: ${escapeHtml(inbox.name)}`,
    meta.origin ? `From: ${escapeHtml(meta.origin)}` : null,
    meta.country ? `Country: ${escapeHtml(meta.country)}` : null,
    `Received: ${escapeHtml(when)}`,
    `Record: ${escapeHtml(meta.recordId)}`,
  ].filter(Boolean);

  const html =
    `<!doctype html><html><body style="margin:0;padding:24px;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">` +
    `<div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden">` +
    `<div style="padding:18px 20px;border-bottom:1px solid #e5e7eb"><div style="font-size:12px;color:#6b7280;text-transform:none">${meta.isTest ? "Test submission · " : ""}${escapeHtml(inbox.name)}</div>` +
    `<div style="font-size:17px;font-weight:700;color:#111827;margin-top:2px">${escapeHtml(subject)}</div></div>` +
    `<table style="width:100%;border-collapse:collapse" cellpadding="0" cellspacing="0">${rows}</table>` +
    (replyTo
      ? `<div style="padding:12px 16px;background:#fff7ed;color:#9a3412;font-size:13px">Hit reply to respond to <b>${escapeHtml(replyTo)}</b>.</div>`
      : "") +
    `<div style="padding:12px 16px;color:#9ca3af;font-size:12px">${footerBits.join(" · ")}</div></div></body></html>`;

  const text =
    fields.map(([k, v]) => `${k}:\n${v}`).join("\n\n") +
    (replyTo ? `\n\n— Reply to this email to respond to ${replyTo}.` : "") +
    `\n\n--\n${footerBits.map((b) => (b ?? "").replace(/&amp;/g, "&")).join(" | ")}`;

  return { subject, html, text, replyTo };
}

export interface DeliveryError {
  code: string;
  message: string;
}

export function describeError(e: unknown): DeliveryError {
  if (e && typeof e === "object") {
    const err = e as { code?: unknown; message?: unknown; name?: unknown };
    const code = typeof err.code === "string" ? err.code : err instanceof TypeError ? "E_BAD_MESSAGE" : "E_UNKNOWN";
    return { code, message: String(err.message ?? err.name ?? "Unknown error").slice(0, 500) };
  }
  return { code: "E_UNKNOWN", message: String(e).slice(0, 500) };
}

export const ERROR_HINTS: Record<string, string> = {
  E_RECIPIENT_PLAN_RESTRICTED:
    "That address isn't a verified destination, and Cloudflare only sends to verified ones on the Workers Free plan. Approve it in Cloudflare under Email Routing → Destination addresses, test it from a Resend domain, or move the account to Workers Paid.",
  E_RECIPIENT_NOT_ALLOWED: "An address isn't allowed for this Worker's email binding, or the sender domain isn't onboarded for Email Sending. Check the Worker's send_email setting, and onboard the domain under Compute → Email Service → Email Sending.",
  E_SENDER_DOMAIN_NOT_AVAILABLE: "Cloudflare doesn't have this sender domain, or it isn't in the account this Worker runs on. Onboard it under Compute → Email Service → Email Sending, in the same Cloudflare account, and check its DNS under Account settings → Email providers.",
  E_SENDER_DOMAIN_NOT_CONFIGURED: "The sender domain has no Email Sending configuration.",
  E_EMAIL_SENDING_NOT_READY: "Domain onboarding is still in progress. Retry in a few minutes.",
  E_RATE_LIMIT_EXCEEDED: "Cloudflare's per-zone sending rate limit was hit. Retry shortly.",
  E_DAILY_LIMIT_EXCEEDED: "Cloudflare's daily sending quota was reached.",
  E_EMAIL_UNAVAILABLE: "Email isn't available for this account's plan.",
  E_RECIPIENT_NOT_VERIFIED: "That address isn't verified. Verify it under Account settings → Email destinations.",
  E_RECIPIENT_SUPPRESSED: "An address is on Cloudflare's suppression list.",
  E_RESEND_DOMAIN_NOT_VERIFIED: "The sender domain isn't verified in Resend. Add the DNS records Resend shows for it, then try again.",
  E_RESEND_TEST_DOMAIN: "Resend only lets its test domain send to your own address. Use a domain you've verified in Resend.",
  E_RESEND_BAD_KEY: "Resend didn't accept the API key. Create a new one and reconnect under Account settings → Email providers.",
  E_RESEND_RATE_LIMIT: "Resend's rate limit was hit. Try again in a moment.",
  E_RESEND_QUOTA: "Your Resend sending quota is used up.",
};

export async function sendMail(
  env: Env,
  /** `messageId`: the stored message this is a copy of, so that a retry can be told from a new email. */
  m: { messageId?: string; provider: ForwardProvider; from: string; fromName: string; to: string[]; composed: Composed; submission?: Submission },
): Promise<{ messageId: string }> {
  const fromName = cleanLine(m.fromName, 80).replace(/[<>"\;:,@]/g, "");
  if (env.EXTENSION) {
    // With accounts email only goes through the extension's relay, whatever the inbox says about a provider or a sender.
    // Nothing else is tried: an account that can't send, doesn't send.
    if (env.TENANT === undefined || !env.EXTENSION.email) throw Object.assign(new Error("Email isn't available for this account."), { code: "E_EMAIL_UNAVAILABLE" });
    if (!m.submission) throw Object.assign(new Error("Email isn't available for this message."), { code: "E_EMAIL_UNAVAILABLE" });
    return env.EXTENSION.email.send(env, { messageId: m.messageId, to: m.to, fromName, composed: m.composed, submission: m.submission });
  }
  if (m.provider === "resend") {
    return sendViaResend(env, { from: m.from, fromName, to: m.to, subject: m.composed.subject, html: m.composed.html, text: m.composed.text, replyTo: m.composed.replyTo });
  }
  return env.EMAIL.send({
    to: m.to,
    from: fromName ? { email: m.from, name: fromName } : m.from,
    subject: m.composed.subject,
    html: m.composed.html,
    text: m.composed.text,
    ...(m.composed.replyTo ? { replyTo: m.composed.replyTo } : {}),
  });
}
