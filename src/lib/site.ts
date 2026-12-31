/** Turns what a person types ("example.com", "https://www.example.com/contact") into allowed CORS origins. */
export function originsFromSite(input: string): string[] {
  const t = input.trim();
  if (!t) return [];
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return [];
  }
  const host = u.hostname.toLowerCase();
  if (host !== "localhost" && !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(host) && !isIp(host)) return [];
  const port = u.port ? `:${u.port}` : "";
  const origins = [`${u.protocol}//${host}${port}`];
  // Most sites answer on both example.com and www.example.com.
  if (host.startsWith("www.")) origins.push(`${u.protocol}//${host.slice(4)}${port}`);
  else if (!isIp(host) && host !== "localhost" && host.split(".").length === 2) origins.push(`${u.protocol}//www.${host}${port}`);
  return origins;
}

const isIp = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h);

const HOSTED = [".workers.dev", ".pages.dev", ".netlify.app", ".vercel.app", ".github.io", ".onrender.com", ".herokuapp.com"];

/** Best guess at the domain to send from: the site's registrable host, unless it's a free hosting subdomain. */
export function senderDomainFromSite(input: string): string {
  const o = originsFromSite(input)[0];
  if (!o) return "";
  const host = new URL(o).hostname.replace(/^www\./, "");
  if (host === "localhost" || isIp(host) || HOSTED.some((s) => host.endsWith(s))) return "";
  return host;
}

/** Short "where does this category get its messages from" label, shown next to the name so inboxes are easy to tell apart. */
export function inboxSource(m: { mode: "server" | "browser"; allowed_origins: string[] }): string {
  if (m.mode === "server") return "Your server";
  const host = (m.allowed_origins[0] ?? "").replace(/^https?:\/\//, "").replace(/^www\./, "");
  return host || "No website set";
}
