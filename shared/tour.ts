// The guided tour: the short guides the dashboard shows, once each, and where it is up to.

/** Every guide there is, in the order they are offered when more than one is waiting. */
export const TOUR_GUIDES = ["main", "inbox", "rules", "rule-editor", "relays", "add-relay"] as const;
export type TourGuide = (typeof TOUR_GUIDES)[number];

export interface TourState {
  /** Whether guides are shown by themselves. Turned on when an account makes its first inbox, or the tour is asked for again. */
  on: boolean;
  /** The guides already seen through or skipped. */
  done: TourGuide[];
}

export const NO_TOUR: TourState = { on: false, done: [] };

/** What was stored, or sent, as a tour state; anything else is left out. */
export function parseTour(raw: unknown): TourState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { on?: unknown; done?: unknown };
  if (typeof r.on !== "boolean" || !Array.isArray(r.done)) return null;
  const done = TOUR_GUIDES.filter((g) => (r.done as unknown[]).includes(g));
  return { on: r.on, done };
}
