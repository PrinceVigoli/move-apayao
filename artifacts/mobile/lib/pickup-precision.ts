/**
 * Pure helpers for the precise pickup location (Part 24).
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import { distanceMeters } from "./terminal-pickup";

/** Street-level map zoom: about zoom 17-18, a few hundred metres across. */
export const STREET_ZOOM_DELTA = 0.003;

/** A best fix worse than this is "approximate": the pin must be confirmed. */
export const APPROXIMATE_ACCURACY_M = 50;

/** How long the location is watched for a better fix, from the first fix. */
export const FIX_WATCH_MS = 10_000;

/**
 * How long to wait for the FIRST fix before falling back to a one-off
 * `getCurrentPositionAsync` (a cold GPS start in rural Apayao can be slow).
 */
export const FIRST_FIX_TIMEOUT_MS = 20_000;

/**
 * When the precise watch must next act (fix round 1, I2): with no fix yet,
 * at `startedAtMs + FIRST_FIX_TIMEOUT_MS` it gives up waiting and falls back;
 * once the first fix arrived, the 10 s improvement window runs from that
 * fix, not from the start of the watch.
 */
export function fixWatchDeadline(state: {
  startedAtMs: number;
  firstFixAtMs: number | null;
}): { atMs: number; kind: "first_fix_timeout" | "window_end" } {
  if (state.firstFixAtMs === null) {
    return { atMs: state.startedAtMs + FIRST_FIX_TIMEOUT_MS, kind: "first_fix_timeout" };
  }
  return { atMs: state.firstFixAtMs + FIX_WATCH_MS, kind: "window_end" };
}

/** An older position is taken again before it becomes the pickup. */
const POSITION_MAX_AGE_MS = 30_000;

export function isOldFix(fixedAtMs: number | null, nowMs: number): boolean {
  return fixedAtMs === null || nowMs - fixedAtMs > POSITION_MAX_AGE_MS;
}

/** The API's upper bound for `pickupAccuracyM`. */
export const MAX_PICKUP_ACCURACY_M = 10_000;

export const APPROXIMATE_LOCATION_COPY =
  "Your location is approximate — drag the pin to your exact pickup spot";

/**
 * Where the current pickup point came from:
 * - `gps`: the device's best fix;
 * - `terminal`: the nearest-terminal default (applied from an accurate fix);
 * - `manual`: the passenger dragged the pin, tapped the map or searched;
 * - `cleared`: the passenger emptied it or is typing another place.
 * `null` means a pickup was never set.
 */
export type PickupOrigin = "gps" | "terminal" | "manual" | "cleared" | null;

/** The API's `pickupSource` values (openapi CreateTripBody). */
export type PickupSource = "gps" | "pin_adjusted" | "terminal";

/**
 * The `pickupSource` sent with the booking. The terminal default (the app
 * snapped the pickup to the nearest trike terminal) reports `terminal`, so
 * reports can tell it apart from a plain device fix.
 */
export function pickupSourceFor(origin: PickupOrigin): PickupSource | null {
  if (origin === null || origin === "cleared") return null;
  if (origin === "manual") return "pin_adjusted";
  return origin === "terminal" ? "terminal" : "gps";
}

function knownAccuracy(m: number | null | undefined): m is number {
  return typeof m === "number" && Number.isFinite(m) && m >= 0;
}

/**
 * Whether Book must first ask the passenger to confirm the pin: the pickup
 * is the device fix and that fix is worse than 50 m (or of unknown accuracy).
 * A pin the passenger placed, or the terminal default, needs no confirm.
 */
export function needsPinConfirm(input: {
  origin: PickupOrigin;
  accuracyM: number | null | undefined;
  confirmed: boolean;
}): boolean {
  if (input.origin !== "gps" || input.confirmed) return false;
  if (!knownAccuracy(input.accuracyM)) return true;
  return input.accuracyM > APPROXIMATE_ACCURACY_M;
}

/** `pickupAccuracyM` for the request: one decimal, within the API's range. */
export function pickupAccuracyForRequest(m: number | null | undefined): number | null {
  if (!knownAccuracy(m)) return null;
  return Math.min(MAX_PICKUP_ACCURACY_M, Math.round(m * 10) / 10);
}

export interface Fix {
  lat: number;
  lon: number;
  accuracyM: number | null;
  fixedAtMs: number;
}

/**
 * The better of two fixes: the smaller known accuracy wins, a tie takes the
 * newer fix, and a fix of unknown accuracy never replaces a known one.
 */
export function betterFix<T extends Fix>(current: T | null, candidate: T): T {
  if (current === null) return candidate;
  const a = current.accuracyM;
  const b = candidate.accuracyM;
  if (!knownAccuracy(b)) return knownAccuracy(a) ? current : candidate;
  if (!knownAccuracy(a)) return candidate;
  if (b < a) return candidate;
  if (b === a && candidate.fixedAtMs >= current.fixedAtMs) return candidate;
  return current;
}

/**
 * Whether the pickup should move to a newer, better device fix. Only a
 * pickup that still is the device fix follows it, never once the passenger
 * touched the pin or committed to the booking. A pickup that was never set is
 * always seeded from the fix; one the passenger cleared stays empty.
 */
export function shouldFollowGpsFix(input: {
  origin: PickupOrigin;
  pinTouched: boolean;
  committed: boolean;
}): boolean {
  if (input.origin === null) return true;
  if (input.committed) return false;
  return input.origin === "gps" && !input.pinTouched;
}

/** Back this soon, a pin the passenger said is right still is. */
const CONFIRMED_PIN_AWAY_MS = 60_000;

/**
 * Whether the pickup must be taken again when the passenger comes back to the
 * booking screen or to the app: they may be somewhere else by now. A pin they
 * placed or emptied themselves is theirs and stays as it is.
 */
export function pickupIsOld(input: {
  origin: PickupOrigin;
  /** They said that this pin is right. */
  confirmed: boolean;
  /** When the position it was taken from was measured; null without a pickup. */
  fixAtMs: number | null;
  awayMs: number;
  nowMs: number;
}): boolean {
  if (input.origin === "manual" || input.origin === "cleared") return false;
  if (input.confirmed && input.awayMs <= CONFIRMED_PIN_AWAY_MS) return false;
  return isOldFix(input.fixAtMs, input.nowMs);
}

type LatLng = { latitude: number; longitude: number };

/** Taken again farther than this from the old pickup, it is not a better position of the same place. */
const OTHER_PLACE_M = 100;

/** The place of a pickup that moves by itself, for the map. */
export interface PickupPlace {
  /** Another number: another place. */
  no: number;
  /** The pickup that had to be taken again, with the accuracy of its position; null when none had. */
  before: (LatLng & { accuracyM: number | null }) | null;
}

/**
 * After every move of the pickup: whether the passenger came back at another
 * place. `accuracyM`: how far off the phone says this position can be, null
 * until there is a new one. A position is hardly ever off by more than twice
 * that. So a rough one near the old place can still be the same place, and the
 * next ones count too, until one is surely somewhere else.
 */
export function nextPickupPlace(place: PickupPlace, pickup: LatLng | null, accuracyM: number | null): PickupPlace {
  const { no, before } = place;
  if (!before) return place;
  // Emptied: the next pickup is a first one anyway.
  if (!pickup) return { no, before: null };
  if (accuracyM === null) return place;
  const at = ({ latitude, longitude }: LatLng) => ({ lat: latitude, lon: longitude });
  const canBeOffM = 2 * Math.hypot(before.accuracyM ?? 0, accuracyM);
  const surelyOther = distanceMeters(at(before), at(pickup)) > OTHER_PLACE_M + canBeOffM;
  return surelyOther ? { no: no + 1, before: null } : place;
}

/**
 * Back again: the pickup is taken anew. The next positions are measured from
 * the place the map showed, so from the first one, also when the passenger
 * comes back twice before it moved far. But a rough one can be hundreds of
 * metres off: it gives way to the last pickup when that is known more than
 * twice as well. A pin the passenger said is right counts as exact.
 */
export function pickupTakenAgain(
  place: PickupPlace,
  last: { pickup: LatLng | null; accuracyM: number | null; confirmed: boolean },
): PickupPlace {
  const { no, before } = place;
  const accuracyM = last.confirmed ? 0 : last.accuracyM;
  if (before && (before.accuracyM ?? 0) <= Math.max(APPROXIMATE_ACCURACY_M, 2 * (accuracyM ?? Infinity))) return place;
  return { no, before: last.pickup && { ...last.pickup, accuracyM } };
}

export type PointField = "pickup" | "dropoff";

/**
 * Drops answers that come too late: a place name or position that was asked
 * for before the passenger typed, tapped or cleared that field again. Every
 * change of a field calls `start`; an answer counts only while the function
 * it got back still says true.
 */
export function createLookups() {
  const latest = { pickup: 0, dropoff: 0 };
  return {
    start(field: PointField): () => boolean {
      const mine = ++latest[field];
      return () => mine === latest[field];
    },
  };
}
