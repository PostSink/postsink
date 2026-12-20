// Where the dashboard's guided tour is up to, per account (or for the one owner), so it is shown once and not again on another device.

import type { Env } from "./env";
import { getSetting, setSetting, settingKey } from "./settings";
import { NO_TOUR, parseTour, type TourState } from "../shared/tour";

const KEY = "tour";

export async function getTour(env: Env): Promise<TourState> {
  const raw = await getSetting(env, settingKey(env, KEY));
  if (raw === null) return NO_TOUR;
  try { return parseTour(JSON.parse(raw)) ?? NO_TOUR; } catch { return NO_TOUR; }
}

export const saveTour = (env: Env, state: TourState): Promise<void> => setSetting(env, settingKey(env, KEY), JSON.stringify(state));

/** A first inbox was just made: start the tour, unless this account has had it before. */
export async function startTourOnce(env: Env): Promise<void> {
  if ((await getSetting(env, settingKey(env, KEY))) !== null) return;
  await saveTour(env, { on: true, done: [] });
}
