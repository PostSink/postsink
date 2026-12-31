// The guided tour: short guides that point at one part of the screen at a time, with Next, Back and Skip. Each is shown
// once, by itself, while the tour is on (from the account's first inbox), when the page it is about is open; "Take the
// tour" in the account menu starts it again. Where it is up to is kept on the server (worker/tour.ts), so a guide seen on
// one device isn't shown on another. What the guides say is in lib/tour-guides.ts.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import { api, useSession } from "@/lib/api";
import { GUIDES, type TourStep } from "@/lib/tour-guides";
import { cn } from "@/lib/utils";
import { NO_TOUR, TOUR_GUIDES, parseTour, type TourGuide, type TourState } from "@shared/tour";

interface TourApi {
  /** A page offers a guide while it is open; the returned function takes the offer back. */
  request: (guide: TourGuide) => () => void;
  /** Every guide again, from the start. */
  replay: () => void;
}

const TourContext = createContext<TourApi | null>(null);
export const useTour = () => useContext(TourContext);

/** Offers a guide while this is mounted and `ready`. It is shown if the tour is on and it hasn't been seen. */
export function useGuide(guide: TourGuide, ready = true) {
  const tour = useTour();
  useEffect(() => (ready && tour ? tour.request(guide) : undefined), [tour, guide, ready]);
}

/** Phones and narrow windows: the width below which the sidebar is a menu over the page (hooks/use-mobile.ts). */
const narrow = () => window.innerWidth < 768;

// ---- where the tour is up to ------------------------------------------------------------------------------------

/** A copy kept in this browser until the server has it, so a save the server refused (an account that can only be looked at) still counts here. */
const localKey = (who: string) => `postsink.tour:${who}`;
function readLocal(key: string): TourState | null {
  try { const raw = localStorage.getItem(key); return raw ? parseTour(JSON.parse(raw)) : null; } catch { return null; }
}
function writeLocal(key: string, state: TourState | null) {
  try { if (state) localStorage.setItem(key, JSON.stringify(state)); else localStorage.removeItem(key); } catch { /* storage unavailable: the server's copy is all there is */ }
}

export function TourProvider({ children }: { children: ReactNode }) {
  const { data: session } = useSession();
  const key = localKey(session?.email ?? window.location.host);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const server = useQuery({
    queryKey: ["tour"],
    queryFn: async () => parseTour((await api<{ tour: unknown }>("/tour")).tour) ?? NO_TOUR,
    retry: false, staleTime: Infinity, refetchOnWindowFocus: false,
  });
  const [local, setLocal] = useState(() => readLocal(key));
  useEffect(() => setLocal(readLocal(key)), [key]);

  const base = server.data ?? NO_TOUR;
  const state: TourState = local ? { on: local.on, done: TOUR_GUIDES.filter((g) => local.done.includes(g) || base.done.includes(g)) } : base;
  const loaded = !server.isPending; // a server that doesn't answer counts as "no tour"

  const save = useCallback((next: TourState) => {
    qc.setQueryData(["tour"], next);
    writeLocal(key, next);
    setLocal(next);
    api("/tour", { method: "PUT", body: next }).then(() => { writeLocal(key, null); setLocal(null); }, () => { /* kept in this browser */ });
  }, [key, qc]);

  // The guides that open pages offer, and the one being shown.
  const [wanted, setWanted] = useState<TourGuide[]>([]);
  const [running, setRunning] = useState<TourGuide | null>(null);
  const request = useCallback((guide: TourGuide) => {
    setWanted((w) => [...w, guide]);
    return () => setWanted((w) => { const i = w.indexOf(guide); return i < 0 ? w : [...w.slice(0, i), ...w.slice(i + 1)]; });
  }, []);

  useEffect(() => {
    if (running) {
      // The page it was about has gone (Back, say): stop, without counting it as seen.
      if (!wanted.includes(running)) setRunning(null);
      return;
    }
    if (!loaded || !state.on) return;
    const next = TOUR_GUIDES.find((g) => wanted.includes(g) && !state.done.includes(g));
    if (!next) return;
    // A moment for the page to finish drawing (and sliding in) first, and never over something that is waiting for an answer.
    const busy = () => !!document.querySelector('[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"]');
    const t = setInterval(() => { if (!busy()) setRunning(next); }, 450);
    return () => clearInterval(t);
  }, [running, wanted, loaded, state.on, state.done]);

  const end = useCallback((guide: TourGuide, skipped: boolean) => {
    setRunning(null);
    // Skipping the first guide means no more of them; skipping a later one, just that one.
    save({ on: guide === "main" && skipped ? false : state.on, done: TOUR_GUIDES.filter((g) => g === guide || state.done.includes(g)) });
  }, [save, state.on, state.done]);

  const replay = useCallback(() => {
    setRunning(null);
    save({ on: true, done: [] });
    if (!pathname.startsWith("/mail")) navigate("/mail");
  }, [save, pathname, navigate]);

  const api_ = useMemo<TourApi>(() => ({ request, replay }), [request, replay]);
  return (
    <TourContext.Provider value={api_}>
      {children}
      {running && <TourLayer key={running} guide={running} onEnd={(skipped) => end(running, skipped)} />}
    </TourContext.Provider>
  );
}

// ---- one guide on screen ----------------------------------------------------------------------------------------

interface Rect { x: number; y: number; w: number; h: number }
interface Geometry { box: Rect; target: Rect | null }

/** The element a step points at that can be seen: some are drawn twice, once for a phone and once for a computer. */
function findTarget(name: string): Element | null {
  for (const el of document.querySelectorAll(`[data-tour="${name}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden") return el;
  }
  return null;
}

const same = (a: Geometry | null, b: Geometry) => !!a && JSON.stringify(a) === JSON.stringify(b);
const MARGIN = 12;
const GAP = 12;
const PAD = 6;

/** Where the card goes: under the target, else over it, else beside it, else inside its bottom edge (a target as big as the screen). */
function place(g: Geometry, card: { w: number; h: number }): { top: number; left: number } {
  const { box, target: t } = g;
  const clampX = (x: number) => Math.min(Math.max(MARGIN, x), box.w - card.w - MARGIN);
  const clampY = (y: number) => Math.min(Math.max(MARGIN, y), box.h - card.h - MARGIN);
  if (!t) return { top: clampY((box.h - card.h) / 2), left: clampX((box.w - card.w) / 2) };
  const midX = clampX(t.x + t.w / 2 - card.w / 2);
  const midY = clampY(t.y + t.h / 2 - card.h / 2);
  if (box.h - (t.y + t.h + PAD) >= card.h + GAP + MARGIN) return { top: t.y + t.h + PAD + GAP, left: midX };
  if (t.y - PAD >= card.h + GAP + MARGIN) return { top: t.y - PAD - GAP - card.h, left: midX };
  if (box.w - (t.x + t.w + PAD) >= card.w + GAP + MARGIN) return { top: midY, left: t.x + t.w + PAD + GAP };
  if (t.x - PAD >= card.w + GAP + MARGIN) return { top: midY, left: t.x - PAD - GAP - card.w };
  return { top: clampY(Math.min(t.y + t.h, box.h) - card.h - MARGIN), left: midX };
}

function TourLayer({ guide, onEnd }: { guide: TourGuide; onEnd: (skipped: boolean) => void }) {
  const { openMobile, setOpenMobile } = useSidebar();
  // Steps that can't apply here are left out before the count is shown.
  const steps = useMemo<TourStep[]>(() => {
    const c = { phone: narrow() };
    return GUIDES[guide].filter((s) => !s.when || s.when(c));
  }, [guide]); // eslint-disable-line react-hooks/exhaustive-deps

  const [at, setAt] = useState(0);
  /** The step on screen and what it points at. It changes once the next step's target is found, so nothing flickers in between. */
  const [shown, setShown] = useState<{ at: number; el: Element | null } | null>(null);
  const forward = useRef(true);
  const openedMenu = useRef(false);
  const ended = useRef(false);
  const finish = useCallback((skipped: boolean) => { if (!ended.current) { ended.current = true; onEnd(skipped); } }, [onEnd]);
  const go = useCallback((i: number) => {
    forward.current = i >= at;
    if (i >= steps.length) finish(false);
    else setAt(Math.max(0, i));
  }, [at, steps.length, finish]);

  // Find what this step points at, opening the phone's menu first when it is in there.
  useEffect(() => {
    const step = steps[at];
    if (narrow()) {
      if (step.sidebar && !openMobile) { setOpenMobile(true); openedMenu.current = true; }
      if (!step.sidebar && openedMenu.current) { setOpenMobile(false); openedMenu.current = false; }
    }
    if (!step.target) { setShown({ at, el: null }); return; }
    const started = performance.now();
    let frame = 0;
    const look = () => {
      const el = findTarget(step.target!);
      if (el) {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        setShown({ at, el });
      } else if (performance.now() - started > (step.optional && !step.sidebar ? 150 : 900)) {
        if (step.optional) go(forward.current || at === 0 ? at + 1 : at - 1);
        else setShown({ at, el: null });
      } else frame = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps

  // Put the phone's menu away again, and focus back where it was, once the guide is over.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => {
      if (openedMenu.current) setOpenMobile(false);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Escape skips. Caught before a drawer the guide is in would take it as "close the drawer".
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [finish]);

  // In an open drawer or the phone's menu, the guide is drawn inside it: everything outside one is shut off while it is open.
  const host = (shown?.el?.closest('[role="dialog"]') as HTMLElement | null) ?? document.body;
  const layer = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState<Geometry | null>(null);
  // Follow the target as the page scrolls, resizes or slides, measured against the layer itself (whatever it is fixed to).
  useEffect(() => {
    if (!shown) return;
    let frame = 0;
    const tick = () => {
      const l = layer.current?.getBoundingClientRect();
      if (l) {
        const r = shown.el?.isConnected ? shown.el.getBoundingClientRect() : null;
        const next: Geometry = { box: { x: 0, y: 0, w: Math.round(l.width), h: Math.round(l.height) }, target: r ? { x: Math.round(r.left - l.left), y: Math.round(r.top - l.top), w: Math.round(r.width), h: Math.round(r.height) } : null };
        setGeo((g) => (same(g, next) ? g : next));
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [shown, host]);

  const card = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const c = card.current;
    if (!c) return;
    const next = { w: c.offsetWidth, h: c.offsetHeight };
    setSize((s) => (s && s.w === next.w && s.h === next.h ? s : next));
  });
  // Each new step takes the focus, so a screen reader reads it and Enter goes on.
  // Once more a little later, in case the phone's menu, closing, handed the focus back to its button.
  useEffect(() => {
    if (!shown || !size) return;
    const take = () => { if (card.current && !card.current.contains(document.activeElement)) card.current.focus({ preventScroll: true }); };
    take();
    const t = setTimeout(take, 400);
    return () => clearTimeout(t);
  }, [shown?.at, !!size]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!shown) return null;
  const step = steps[shown.at];
  const last = shown.at === steps.length - 1;
  /** The next step's target is still being looked for: the buttons wait, so a second press doesn't skip a step. */
  const moving = shown.at !== at;
  const body = typeof step.body === "function" ? step.body(shown.el) : step.body;
  const spot = geo?.target && {
    left: Math.max(2, geo.target.x - PAD), top: Math.max(2, geo.target.y - PAD),
    width: Math.min(geo.target.w + PAD * 2, geo.box.w - 4), height: Math.min(geo.target.h + PAD * 2, geo.box.h - 4),
  };
  const spotGeo: Geometry | null = geo && spot ? { box: geo.box, target: { x: spot.left + PAD, y: spot.top + PAD, w: spot.width - PAD * 2, h: spot.height - PAD * 2 } } : geo;
  const where = spotGeo && size ? place(spotGeo, size) : null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") { e.preventDefault(); if (!moving) go(shown.at + 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); if (!moving && shown.at > 0) go(shown.at - 1); }
    else if (e.key === "Enter" && e.target === card.current) { e.preventDefault(); if (!moving) go(shown.at + 1); }
    else if (e.key === "Tab") {
      // Keep the keyboard in the card while the rest of the page can't be used.
      const items = [...(card.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
      if (!items.length) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i === items.length - 1 ? 0 : i + 1);
      e.preventDefault();
      items[next].focus();
    }
  };

  const id = `tour-${guide}`;
  return createPortal(
    // The layer takes every press, so nothing under it changes while a step is shown.
    <div ref={layer} data-tour-layer="" className="fixed inset-0 z-[60]" onPointerDown={(e) => e.stopPropagation()}>
      {spot
        ? <div aria-hidden className="pointer-events-none absolute rounded-xl shadow-[0_0_0_9999px_rgb(0_0_0/0.5)] ring-2 ring-primary motion-safe:transition-[left,top,width,height] motion-safe:duration-300 motion-safe:ease-out dark:shadow-[0_0_0_9999px_rgb(0_0_0/0.62)]" style={spot} />
        : <div aria-hidden className="absolute inset-0 bg-black/50 dark:bg-black/60" />}
      <div ref={card} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`} tabIndex={-1} onKeyDown={onKeyDown}
        className={cn("absolute w-[min(320px,calc(100%-24px))] rounded-xl border bg-popover p-3.5 text-popover-foreground shadow-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          where && "motion-safe:transition-[top,left] motion-safe:duration-300 motion-safe:ease-out")}
        style={where ? { top: where.top, left: where.left } : { top: 0, left: 0, visibility: "hidden" }}>
        <div key={shown.at} className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-300">
          <p className="text-xs font-medium text-muted-foreground" aria-hidden>{shown.at + 1} of {steps.length}</p>
          <h2 id={`${id}-title`} className="mt-0.5 font-semibold text-balance">{step.title}</h2>
          <p id={`${id}-body`} className="mt-1 text-pretty text-muted-foreground">{body}</p>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Button variant="ghost" className="text-muted-foreground max-md:h-10" onClick={() => finish(true)}>Skip</Button>
          <div className="ml-auto flex gap-2">
            {shown.at > 0 && <Button variant="outline" className="max-md:h-10" disabled={moving} onClick={() => go(shown.at - 1)}>Back</Button>}
            <Button className="max-md:h-10" disabled={moving} onClick={() => go(shown.at + 1)}>{last ? "Done" : "Next"}</Button>
          </div>
        </div>
      </div>
    </div>,
    host,
  );
}
