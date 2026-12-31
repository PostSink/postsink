import { keepPreviousData, useInfiniteQuery, useQuery, useMutation, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";
import type {
  AgentKey, Analytics, ApiKey, DeliveryLog, Destination, DestinationAddress, EmailChoice, ForwardProvider, Inbox, InboxWithStats, InstanceInfo, MessageRecord, SendingDomain, SenderStats, SessionInfo,
} from "@shared/types";
import type { Rule } from "@shared/rules";
import type { Category, Source } from "@shared/sources";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public field?: string, public data?: any) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/admin${path}`, {
    method: init.method ?? "GET",
    headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
  });
  let data: any = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || data?.ok === false) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? `Request failed (${res.status})`, e.field, data);
  }
  return data as T;
}

const q = <T,>(key: unknown[], path: string, opts?: Partial<UseQueryOptions<T>>) =>
  useQuery<T>({ queryKey: key, queryFn: () => api<T>(path), ...opts });

export const useSession = () =>
  useQuery<SessionInfo>({ queryKey: ["session"], queryFn: () => api<SessionInfo>("/session"), retry: false, staleTime: 30_000 });

export const useInstance = (opts?: { enabled?: boolean }) => q<{ instance: InstanceInfo; version: string }>(["instance"], "/instance", opts);
/**
 * `useInstance`, with what the Worker knows by itself standing in until Cloudflare has answered, so a page can be drawn at
 * once. While `checking`, the Cloudflare account and its Workers plan aren't known yet.
 */
export function useInstanceSoon() {
  const full = useInstance();
  const local = q<{ instance: InstanceInfo; version: string }>(["instance", "local"], "/instance?local=1", { enabled: !full.data });
  return { data: full.data ?? local.data, checking: !full.data && full.isPending };
}
/**
 * Counts per inbox (each read from an index and capped at 1000, so cheap at any size). Not polled: it refreshes on window
 * focus, after any change made here, and when the message list notices a new message.
 */
export const useInboxes = () => q<{ inboxes: InboxWithStats[] }>(["inboxes"], "/inboxes");
/** The one inbox: its address and settings, what may post to it, its categories (with unread counts), its relays and its read keys. */
export interface Box { inbox: Inbox | null; sources: Source[]; categories: Category[]; keys: ApiKey[]; destinations: Destination[] }
export const useBox = () => q<Box>(["inbox"], "/inbox");
/** The same with `stats.total` counted, which reads every message: only for the settings page. */
export const useInboxTotals = () => q<{ inboxes: InboxWithStats[] }>(["inboxes", "totals"], "/inboxes?totals=1");
/** A count from `stats`, which stops at 1000. */
export const countLabel = (n: number) => (n >= 1000 ? "999+" : n.toLocaleString("en-US"));
export const useInbox = (id: string) => q<{ inbox: Inbox; keys: ApiKey[]; destinations: Destination[] }>(["inbox", id], `/inboxes/${id}`);

export const useAgentKeys = () => q<{ keys: AgentKey[] }>(["agent-keys"], "/agent-keys");

export const useRules = (id: string, enabled = true) => q<{ rules: Rule[] }>(["rules", id], `/inboxes/${id}/rules`, { enabled });

export const useAnalytics = (range: string, category?: string) =>
  q<{ analytics: Analytics }>(["analytics", range, category ?? "all"], `/analytics?range=${range}${category ? `&category=${category}` : ""}`, { placeholderData: keepPreviousData }); // the chart moves from one range to the next

export type Folder = "inbox" | "starred" | "spam" | "archived" | "all" | "failed" | "trash";
export interface MessageFilters { category?: string; source?: string; folder?: Folder; unread?: boolean; search?: string }
export interface MessagePage { messages: MessageRecord[]; next_before: number | null }
/** The message list, newest first, loading older pages on demand. Re-checks every 20 s so new mail shows up. */
export function useMessages(f: MessageFilters) {
  return useInfiniteQuery<MessagePage, ApiError>({
    queryKey: ["messages", f],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: "30" });
      if (f.category) p.set("category", f.category);
      if (f.source) p.set("source", f.source);
      if (f.folder) p.set("folder", f.folder);
      if (f.unread) p.set("unread", "1");
      if (f.search) p.set("search", f.search);
      if (pageParam) p.set("before", String(pageParam));
      return api<MessagePage>(`/messages?${p}`);
    },
    getNextPageParam: (last) => last.next_before ?? undefined,
    // A search reads every message it looks through, so its results aren't re-checked on a timer.
    refetchInterval: f.search ? false : 20_000,
    placeholderData: (prev) => prev,
  });
}
export const useMessage = (id: string | null) =>
  useQuery<{ message: MessageRecord; delivery_log: DeliveryLog[] }>({ queryKey: ["message", id], queryFn: () => api(`/messages/${id}`), enabled: !!id, retry: false });

/** Everything that depends on what's in the mailbox. */
export const MAIL_KEYS: unknown[][] = [["messages"], ["message"], ["inboxes"], ["inbox"], ["analytics"]];

/** The one list of addresses email can go to, each tested per provider. */
export const useDestinations = () =>
  q<{ addresses: DestinationAddress[] }>(["destinations"], "/email/addresses", { retry: false });
/** What a domain or an address has done (worker/sender-stats.ts). Read when its drawer is open. */
export type StatsTarget = { kind: "domain"; provider: ForwardProvider; name: string } | { kind: "address"; email: string };
export const useSenderStats = (target: StatsTarget | null) =>
  useQuery<{ stats: SenderStats }>({
    queryKey: ["sender-stats", target],
    queryFn: () => api(target!.kind === "domain" ? `/email/stats/domain/${target!.provider}/${encodeURIComponent(target!.name)}` : `/email/stats/address/${encodeURIComponent((target as { email: string }).email)}`),
    enabled: !!target, retry: false,
  });
/** Every domain mail is sent from, with its provider, and whether Resend is connected and may list its domains. */
export const useDomains = () =>
  q<{ domains: SendingDomain[]; resend: { configured: boolean; domains_readable: boolean } }>(["domains"], "/email/domains", { retry: false });
/** The addresses an inbox can pick as an email relay: tested with the provider (alone) or verified (with accounts). */
export const useEmailChoices = (provider: ForwardProvider, opts?: { enabled?: boolean }) =>
  q<{ managed: boolean; choices: EmailChoice[] }>(["email-choices", provider], `/email/choices?provider=${provider}`, { retry: false, ...opts });

/** Mutation helper that invalidates query keys on success. */
export function useApiMutation<TIn, TOut = any>(fn: (v: TIn) => Promise<TOut>, invalidate: unknown[][] = []) {
  const qc = useQueryClient();
  return useMutation<TOut, ApiError, TIn>({
    mutationFn: fn,
    onSuccess: () => { invalidate.forEach((k) => qc.invalidateQueries({ queryKey: k })); },
  });
}

export const fmtTime = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function timeAgo(ms: number | null): string {
  if (!ms) return "never";
  const s = Math.max(1, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
