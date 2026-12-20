import type { Extension } from "./extension";

export interface SendEmailBinding {
  send(message: {
    to: string | string[];
    from: string | { email: string; name: string };
    subject: string;
    html?: string;
    text?: string;
    replyTo?: string | { email: string; name: string };
    headers?: Record<string, string>;
  }): Promise<{ messageId: string }>;
}

/** A Workers rate-limiting binding: approximate, and counted per Cloudflare location. */
export interface EdgeLimiter {
  limit(opts: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  EMAIL: SendEmailBinding;
  /** Optional R2 bucket for large message bodies (see bodies.ts). */
  BUCKET?: R2Bucket;
  INGEST_LIMITER?: EdgeLimiter;
  /** Optional: a second rate-limiting binding, for password and sign-in attempts (counted before any D1 counter). */
  AUTH_LIMITER?: EdgeLimiter;
  /** Optional: a queue that brings relay retries back when they are due (relay-queue.ts). The cron works without it. */
  RELAY_QUEUE?: { send(body: unknown, opts?: { delaySeconds?: number }): Promise<void> };

  // Secrets
  /** Optional: a second dashboard password, beside the one saved from the dashboard (auth.ts). */
  ADMIN_PASSWORD?: string;
  /**
   * Optional but recommended: a long random value (`openssl rand -base64 32`) that signs dashboard sessions and encrypts stored
   * credentials, kept out of the database (crypto.ts, secret-box.ts). Once set, keep it: removing or changing it makes the
   * stored credentials unreadable. To change it, keep the old value as MASTER_KEY_PREVIOUS for a day while stored values move over.
   */
  MASTER_KEY?: string;
  /** Optional: the MASTER_KEY before the current one, while stored values move over to the new one. */
  MASTER_KEY_PREVIOUS?: string;
  /** Optional: use this Resend API key instead of connecting one from the dashboard. */
  RESEND_API_KEY?: string;
  /** Optional: the address of a server that answers like Resend, for the key above. Without it the key goes to Resend. */
  RESEND_API_URL?: string;
  /**
   * Optional: a VAPID key pair of your own for browser notifications, as `npx web-push generate-vapid-keys` prints it. Without
   * them PostSink makes a key the first time a browser turns notifications on, and keeps it sealed in D1 (webpush.ts).
   */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** Optional: how a push service can reach you, `mailto:you@example.com` or an `https://` address. Defaults to the dashboard's address. */
  VAPID_SUBJECT?: string;

  /** Set by `createWorker`, never configured: another project's accounts, plans and sign-in (extension.ts). */
  EXTENSION?: Extension;
  /** Set by `scopedEnv`, never configured: the account on whose behalf this request runs (with an extension). */
  TENANT?: string;
  /**
   * Set by shards.ts, never configured: the main database (the `DB` binding) when `DB` has been pointed at one of the
   * account's shard. The extension's own tables, instance-wide settings and the shard map are always read here.
   */
  MAIN_DB?: D1Database;
  /** Set by shards.ts, never configured: the name of the shard `DB` is ("main", or a `SHARD_*` binding's name). */
  SHARD?: string;
  // Extra shards are D1 bindings named `SHARD_<NAME>` (shards.ts). They are found by name, so they aren't listed here.

  // Vars
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Only for local development and tests: point the Cloudflare API client at a fake. Leave unset in production. */
  CF_API_BASE?: string;
  /** Only for local development and tests: send chat / push notifications to a fake. Leave unset in production. */
  NOTIFY_API_BASE?: string;
  DEFAULT_RETENTION_DAYS?: string;
  /**
   * Optional: a host name that only takes posted messages, like `in.example.com`. On it, `POST /<inbox id>` is an inbox's
   * address and nothing else answers: no dashboard, no pages, no reading. The dashboard then shows addresses on it.
   */
  INGEST_HOST?: string;
}

export const VERSION = "0.1.0";
