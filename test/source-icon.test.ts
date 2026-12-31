// The icon a source is shown with: the site's own, fetched by the Worker.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../worker/app";
import { migrate } from "../worker/schema";
import { ICON_MAX_BYTES, iconAddresses, imageType } from "../worker/source-icon";
import { siteOf } from "../shared/sources";
import type { Env } from "../worker/env";
import { sqliteD1 } from "./helpers/d1";

afterEach(() => vi.unstubAllGlobals());

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const text = (s: string) => new TextEncoder().encode(s);

async function setup(net: Record<string, () => Response>) {
  const { d1 } = sqliteD1();
  await migrate(d1);
  const env = { DB: d1 } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const app = createApp();
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => { asked.push(url); return net[url]?.() ?? new Response("no", { status: 404 }); });
  let cookie = "";
  const request = (path: string, method = "GET", body?: unknown) =>
    app.request(`http://localhost/api/admin${path}`, { method, headers: { cookie, origin: "http://localhost", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env, ctx);
  cookie = ((await request("/setup", "POST", { password: "a-long-test-password" })).headers.get("set-cookie") ?? "").split(";")[0];
  const { inbox } = (await (await request("/inbox")).json()) as any;
  const icon = async (source: object) => {
    const made = (await (await request(`/inboxes/${inbox.id}/sources`, "POST", source)).json()) as any;
    return request(`/sources/${made.source.id}/icon`);
  };
  return { icon, asked, app, env, ctx, request };
}
const website = (origin: string) => ({ type: "website", name: "Site", allowed_origins: [origin] });

describe("a source's icon", () => {
  it("is the one its site names, kept by the browser and harmless by itself", async () => {
    const w = await setup({
      "https://shop.example/": () => new Response(null, { status: 301, headers: { location: "https://www.shop.example/" } }),
      "https://www.shop.example/": () => new Response(`<link rel=icon href=/tab.png><link rel="apple-touch-icon" href="/tile.png?a=1&amp;b=2">`),
      "https://www.shop.example/tile.png?a=1&b=2": () => new Response(PNG),
    });
    const r = await w.icon(website("https://shop.example"));
    expect([r.status, r.headers.get("content-type"), r.headers.get("cache-control")]).toEqual([200, "image/png", "private, max-age=604800"]);
    expect(r.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PNG);
    expect((await w.request("/inbox")).headers.get("cache-control")).toBe("no-store");
  });

  it("falls back to the usual addresses, and takes no page, or huge file, for an icon", async () => {
    const page = () => new Response("<!doctype html><p>Not found</p>");
    const w = await setup({
      "https://a.example/": page, "https://a.example/apple-touch-icon.png": page, "https://a.example/favicon.ico": () => new Response(new Uint8Array([0, 0, 1, 0, 1])),
      "https://b.example/": page, "https://b.example/favicon.ico": () => new Response(new Uint8Array(ICON_MAX_BYTES + 1).fill(1)),
    });
    expect((await w.icon(website("https://a.example"))).headers.get("content-type")).toBe("image/x-icon");
    const none = await w.icon(website("https://b.example"));
    expect([none.status, none.headers.get("cache-control")]).toEqual([404, "private, max-age=86400"]);
  });

  it("asks only public sites, wherever they redirect", async () => {
    const w = await setup({ "https://c.example/": () => new Response(null, { status: 302, headers: { location: "https://10.0.0.1/" } }) });
    expect((await w.icon(website("https://c.example"))).status).toBe(404);
    expect((await w.icon(website("http://localhost:3000"))).status).toBe(404);
    expect((await w.icon(website("https://nas.local"))).status).toBe(404);
    expect((await w.icon({ type: "key", name: "Script" })).status).toBe(404);
    expect(w.asked.every((u) => u.startsWith("https://c.example/"))).toBe(true);
  });

  it("needs a sign-in", async () => {
    const w = await setup({});
    expect((await w.app.request("http://localhost/api/admin/sources/x/icon", {}, w.env, w.ctx)).status).toBe(401);
    expect(w.asked).toEqual([]);
  });

  it("knows a site and a picture when it sees one", () => {
    const of = (type: string, ...allowed_origins: string[]) => siteOf({ type, allowed_origins } as Parameters<typeof siteOf>[0]);
    expect([of("github"), of("stripe"), of("website", "https://*.example.com"), of("website", "https://example.com"), of("website", "http://example.com"), of("website"), of("url")])
      .toEqual(["github.com", "stripe.com", "example.com", "example.com", null, null, null]);
    expect(imageType(text(`<?xml version="1.0"?>\n<!-- made by hand -->\n<svg xmlns="x"/>`))).toBe("image/svg+xml");
    expect(imageType(text("<html><svg></svg></html>"))).toBeNull();
    expect(iconAddresses(`<link rel="icon" sizes="16x16" href="/s.png"><link rel="shortcut icon" sizes="96x96" href="https://cdn.example/l.png"><link rel="stylesheet" href="/icon.css">`, new URL("https://x.example/")).map(String))
      .toEqual(["https://x.example/apple-touch-icon.png", "https://cdn.example/l.png", "https://x.example/favicon.ico"]);
  });
});
