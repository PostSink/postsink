// How another project builds on this one: many accounts instead of one owner. Nothing here is switched on by a setting.
// PostSink on its own has no extension, and is a dashboard for one person.
//
// An extension supplies who is signed in and what each account may do. Core keeps the isolation: inboxes carry their
// owner, and everything done for an account runs with `scopedEnv` (tenant.ts).

import type { Context, Hono } from "hono";
import type { Env } from "./env";
import type { DestinationType, EmailChoice, PlanUsage } from "../shared/types";
import type { Composed, Submission } from "./mail";

export interface Account { id: string; email: string; name: string }

export interface AccountLimits {
  inboxes: number;
  /** Largest message. Above 64 KB needs the R2 bucket. */
  messageBytes: number;
  /** Shown on the account's settings page. `retention_limit_days` is also enforced on its retention setting. */
  usage: PlanUsage;
}

/** What a plan may leave out: setting up signature checks, exporting, replaying a webhook, sending email, adding a kind of relay. */
export type Feature = "signing" | "export" | "replay" | "email" | `relay:${DestinationType}`;

/** Where accounts' bodies go when there is a bucket, in place of the rule for one owner (bodies.ts). */
export interface BucketRule {
  /** A body of this many bytes or more, as it arrived, is kept in the bucket. Its row keeps a preview for lists. */
  from: number;
  key(accountId: string, inboxId: string, messageId: string): string;
}

/**
 * How email goes out with accounts. An account sets up no provider and no domain: its email goes through this, from the
 * service's own address, and only to addresses the extension says may be sent to. Without it an account can't send email.
 *
 * `send` has to check again whatever `refuse` said when the inbox was saved: it is what retries, manual replays and test sends
 * all go through, and an address may have stopped being allowed since.
 */
export interface EmailRelay {
  /** `messageId` names the stored message this is a copy of; without it (a test) the email stands alone. */
  send(env: Env, m: { messageId?: string; to: string[]; fromName: string; composed: Composed; submission: Submission }): Promise<{ messageId: string }>;
  /** Of these addresses, the ones email can't be sent to now. */
  refuse(env: Env, to: string[]): Promise<string[]>;
  /**
   * Of these addresses, the ones the account has switched off for every inbox. That is its choice, not a failure: a message isn't
   * relayed to them at all (no job, no error, nothing to retry). An inbox's own switch for the relay is separate, and both must be on.
   * Optional: without it every address is on.
   */
  off?(env: Env, to: string[]): Promise<string[]>;
  /** The account's addresses, for choosing one as a relay: each says whether it can be used now, and why not. */
  choices(env: Env): Promise<EmailChoice[]>;
  /** The address email goes out from, for the dashboard to say so. */
  from?(env: Env): string;
}

/** Something an account's owner may want to hear about at once. */
export type Happened = { inbox: { id: string; name: string }; messageId: string; subject: string } & (
  | { kind: "message"; fields: [string, string][]; /** The categories it was filed under, by id. */ categories?: string[] }
  /** A relay has failed and nothing will try it again by itself. */
  | { kind: "relay_failed"; relay: string }
);

export interface Extension {
  /** Who this request is signed in as. Signing in is the extension's job, with its own routes. */
  account(c: Context<{ Bindings: Env }>): Promise<Account | null>;
  /** Removes whatever `account` reads. */
  signOut(c: Context<{ Bindings: Env }>): void;
  /** Ends every session of this account on every device, then signs this request in again. Without it, the dashboard doesn't offer it. */
  signOutEverywhere?(c: Context<{ Bindings: Env }>, accountId: string): Promise<void>;
  /** Extra facts for the signed-out pages, sent with `/api/admin/session`. */
  sessionInfo?(env: Env): Record<string, unknown>;

  limits(env: Env, accountId: string): Promise<AccountLimits>;
  /**
   * Counts one message against the account's allowance; false once it is used up. "hold" (for a message, not spam): keep it, but
   * out of sight and not relayed (`held`), for the service to release later, such as when the allowance starts again. `later` runs work after the sender is answered
   * (the request's `waitUntil`), such as telling the owner the allowance is nearly used.
   */
  allowance(env: Env, accountId: string, kind: "message" | "spam", later?: (work: Promise<unknown>) => void): Promise<boolean | "hold">;
  /** Deletes the messages each account's retention no longer covers. True if it stopped with more still to delete. */
  purge(env: Env): Promise<boolean | void>;
  /** Why the account's plan doesn't include a feature, or null if it does. Without this, every account has them all. */
  refusal?(env: Env, accountId: string, feature: Feature): Promise<string | null>;
  /**
   * Why an account can only be looked at now, or null for an ordinary one. Its inboxes take nothing in, its relays stop, and the
   * dashboard's API answers only reads (and signing out); deleting what is too old goes on.
   */
  readOnly?(env: Env, accountId: string): Promise<string | null>;
  /** Paths of the extension's own that change something and are open to such an account all the same. */
  staysOpen?: string[];
  /**
   * Whether an account is switched off altogether. `readOnly` has to say why for one of these too, and `account` not to let it in;
   * this is what stops its read keys.
   */
  off?(env: Env, accountId: string): Promise<boolean>;
  bucket?: BucketRule;

  email?: EmailRelay;
  /**
   * Where a new website form's copies go when it is made with none: an address the account can already be sent email at (the
   * one it signs in with), or null for none. Without this, a new inbox has no email copies until its owner adds them.
   */
  defaultEmail?(env: Env, accountId: string): Promise<string | null>;
  /** Routes of its own. Anything under `/api/admin/` is behind the same sign-in check as the dashboard's routes. */
  routes?(app: Hono<{ Bindings: Env }>): void;
  /** Tables of its own, versioned apart from core's. */
  migrations?: { version: number; run: (db: D1Database) => Promise<void> }[];
  /** Answers a request for a page or file instead of the built dashboard. */
  page?(request: Request, env: Env): Promise<Response>;
  /** How many due retries one cron run may take. */
  retriesPerRun?: number;
  /** How many rows a cron run copies or deletes when an account moves between shards (shard-move.ts). Each is a query. */
  moveRowsPerRun?: number;
  /** Tells the account (`env.TENANT`) about something, for example on a phone. Runs after the sender is answered. */
  notify?(env: Env, happened: Happened): Promise<void>;
}
