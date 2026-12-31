// The icon of the site a source is, for the list of posts: the dashboard shows it where a mail client shows who wrote. It is
// fetched here rather than by the browser, which would tell each site when its posts are being read (and, through an icon
// service, tell that service which sites these are). The site's own icon is found the way a browser does: what its front page names,
// then the usual addresses. Kept in Cloudflare's cache and the browser's; nothing is stored.

import { publicHost } from "./destinations";

export const ICON_MAX_BYTES = 256 * 1024;
/** How much of a front page is read, looking for its icons. */
const PAGE_MAX_BYTES = 256 * 1024;
const HOPS = 3;
const TIMEOUT_MS = 4000;
const FOUND_S = 7 * 86400;
/** A site without an icon, or that didn't answer, is asked again after a day. */
const MISSING_S = 86400;

const site = (raw: string, base?: string): URL | null => {
  try {
    const u = new URL(raw, base);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && publicHost(u.hostname) ? u : null;
  } catch { return null; }
};

/** The first `max` bytes of an answer, or with `whole`, null when there are more than that. */
async function read(res: Response, max: number, whole: boolean): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  while (size <= max) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
  }
  if (size > max) {
    await reader.cancel().catch(() => {});
    if (whole) return null;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** Gets a public https address, checking each redirect like the address itself. */
async function get(url: URL, max: number, whole: boolean): Promise<{ bytes: Uint8Array; at: URL } | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let at: URL | null = url;
  for (let hop = 0; at && hop <= HOPS; hop++) {
    const res: Response = await fetch(at.href, { redirect: "manual", signal, headers: { "User-Agent": "PostSink (site icon)" } });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      at = site(res.headers.get("Location") ?? "", at.href);
      continue;
    }
    if (!res.ok) { await res.body?.cancel(); return null; }
    const bytes = await read(res, max, whole);
    return bytes && { bytes, at };
  }
  return null;
}

/** What kind of picture this is, by what is in it: a missing file is often answered with a page. */
export function imageType(b: Uint8Array): string | null {
  const starts = (...bytes: number[]) => bytes.every((x, i) => b[i] === x);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0, 0, 1, 0)) return "image/x-icon";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  const text = new TextDecoder().decode(b.subarray(0, 1024));
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "image/webp";
  return /^\uFEFF?\s*(<\?xml[^>]*>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE svg[^>]*>\s*)*<svg[\s>]/i.test(text) ? "image/svg+xml" : null;
}

const attribute = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").replace(/&amp;/gi, "&").trim();
};

/**
 * Where a site's icon may be, best first. An apple-touch-icon is made to be shown as a tile: it is big enough and has a background,
 * while a tab's icon is often a dark mark on nothing, which can't be seen in dark mode.
 */
export function iconAddresses(html: string, page: URL): URL[] {
  const touch: string[] = [], icons: { href: string; size: number }[] = [];
  for (const [tag] of html.matchAll(/<link\s[^>]*>/gi)) {
    const rel = attribute(tag, "rel").toLowerCase().split(/\s+/);
    const href = attribute(tag, "href");
    if (!href) continue;
    if (rel.some((r) => r.startsWith("apple-touch-icon"))) touch.push(href);
    else if (rel.includes("icon")) icons.push({ href, size: /svg/i.test(attribute(tag, "type") + href) ? 1000 : parseInt(attribute(tag, "sizes"), 10) || 0 });
  }
  icons.sort((a, b) => b.size - a.size);
  const all = [touch[0], "/apple-touch-icon.png", icons[0]?.href, "/favicon.ico"].flatMap((href) => (href ? (site(href, page.href) ?? []) : []));
  return all.filter((u, i) => all.findIndex((x) => x.href === u.href) === i);
}

async function findIcon(host: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  const home = site(`https://${host}/`);
  if (!home) return null;
  const page = await get(home, PAGE_MAX_BYTES, false).catch(() => null);
  for (const url of iconAddresses(page ? new TextDecoder().decode(page.bytes) : "", page?.at ?? home)) {
    const got = await get(url, ICON_MAX_BYTES, true).catch(() => null);
    const type = got && imageType(got.bytes);
    if (type) return { bytes: got.bytes, type };
  }
  return null;
}

/** The icon of the site at `host`, or a 404, either to be kept by the browser. */
export async function siteIcon(host: string, later: (job: Promise<unknown>) => void): Promise<Response> {
  const cache = typeof caches === "undefined" ? null : (caches as unknown as { default: Cache }).default;
  const key = `https://source-icon.invalid/${encodeURIComponent(host)}`;
  const answer = (body: BodyInit | null, status: number, type: string | null, keep: number, scope: "public" | "private") => new Response(body, { status, headers: {
    "Cache-Control": `${scope}, max-age=${keep}`,
    // A picture a stranger's site chose, from the dashboard's own address: opened by itself, an SVG may run nothing.
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "X-Content-Type-Options": "nosniff",
    ...(type ? { "Content-Type": type } : {}),
  } });
  const kept = await cache?.match(key);
  // A site with no icon is kept as an empty answer: the cache doesn't hold every 404.
  if (kept) {
    const type = kept.headers.get("Content-Type");
    return type ? answer(kept.body, 200, type, FOUND_S, "private") : answer(null, 404, null, MISSING_S, "private");
  }
  const icon = await findIcon(host);
  if (cache) later(cache.put(key, answer(icon?.bytes ?? null, 200, icon?.type ?? null, icon ? FOUND_S : MISSING_S, "public")).catch(() => {}));
  return icon ? answer(icon.bytes, 200, icon.type, FOUND_S, "private") : answer(null, 404, null, MISSING_S, "private");
}
