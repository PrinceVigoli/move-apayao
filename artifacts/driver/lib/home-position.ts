import type { MapPoint } from "./map-region";

/**
 * Where the Home map shows the driver. On duty it is the live position. Off
 * duty nothing is tracked, so the last known position is used while it is
 * recent. Pure; hooks/useHomePosition.ts reads the phone.
 */

/** Older than this, the vehicle is probably somewhere else. */
export const HOME_POSITION_MAX_AGE_MS = 10 * 60_000;

/** Shown while there is no position at all. */
export const HOME_NO_POSITION_HINT = "Go online to show your position";

type Coords = { lat: number; lon: number };
/** A position and when it was taken (device time). */
export type HomeFix = Coords & { at: number };

export interface HomePosition {
  point: MapPoint | null;
  source: "live" | "last" | "none";
}

const recent = (fix: HomeFix, now: number) => now - fix.at <= HOME_POSITION_MAX_AGE_MS;

export function chooseHomePosition(input: { live: Coords | null; saved: HomeFix | null; now: number }): HomePosition {
  const { live, saved, now } = input;
  if (live) return { point: { latitude: live.lat, longitude: live.lon }, source: "live" };
  if (saved && recent(saved, now)) return { point: { latitude: saved.lat, longitude: saved.lon }, source: "last" };
  return { point: null, source: "none" };
}

/**
 * The position that can say who is near and how far they are. The last known
 * one stays on the map, but the vehicle may have moved on since. The status
 * context keeps its position when location is switched off.
 */
export const livePoint = ({ point, source }: HomePosition, locationOff: boolean): MapPoint | null =>
  source === "live" && !locationOff ? point : null;

/**
 * Whether `location` was taken just now. Off duty the app keeps the last one
 * without its time, so there it is new only when it changed: a trip or run
 * goes on after "Go offline", and the vehicle still moves.
 */
export function isNewLocation(input: { location: Coords | null; seen: Coords | null; isOnline: boolean }): boolean {
  const { location, seen, isOnline } = input;
  return location !== null && (isOnline || location !== seen);
}

export function newerFix(a: HomeFix | null, b: HomeFix | null): HomeFix | null {
  if (!a || !b) return a ?? b;
  return b.at >= a.at ? b : a;
}

/** What `readHomeFix` may ask the phone. None of it may show the driver a question. */
export interface HomeFixReader {
  /** Location is already allowed. */
  granted: () => Promise<boolean>;
  last: () => Promise<HomeFix | null>;
  /** One fix, not a watch. */
  current: () => Promise<Coords>;
  now: () => number;
}

/** The last known position while it is recent, else one new fix; null when neither can be had. */
export async function readHomeFix(phone: HomeFixReader): Promise<HomeFix | null> {
  try {
    if (!(await phone.granted())) return null;
    const last = await phone.last().catch(() => null);
    if (last && recent(last, phone.now())) return last;
    const { lat, lon } = await phone.current();
    return { lat, lon, at: phone.now() };
  } catch {
    // Location is off, or there is no fix indoors.
    return null;
  }
}
