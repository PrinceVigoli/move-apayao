/**
 * Pure helpers for the precise pickup location (Part 24).
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

/** Street-level map zoom: about zoom 17-18, a few hundred metres across. */
export const STREET_ZOOM_DELTA = 0.003;

/** A best fix worse than this is "approximate": the pin must be confirmed. */
export const APPROXIMATE_ACCURACY_M = 50;

/** How long the location is watched for a better fix. */
export const FIX_WATCH_MS = 10_000;

/** The API's upper bound for `pickupAccuracyM`. */
export const MAX_PICKUP_ACCURACY_M = 10_000;

export const APPROXIMATE_LOCATION_COPY =
  "Your location is approximate — drag the pin to your exact pickup spot";

/**
 * Where the current pickup point came from:
 * - `gps`: the device's best fix;
 * - `terminal`: the nearest-terminal default (applied from an accurate fix);
 * - `manual`: the passenger dragged the pin, tapped the map or searched.
 * `null` means no pickup is set.
 */
export type PickupOrigin = "gps" | "terminal" | "manual" | null;

/** The API's `pickupSource` values (openapi CreateTripBody). */
export type PickupSource = "gps" | "pin_adjusted";

/**
 * The `pickupSource` sent with the booking. The API has no terminal value:
 * the terminal default is chosen automatically from the GPS fix with no
 * passenger input, so it reports `gps`.
 */
export function pickupSourceFor(origin: PickupOrigin): PickupSource | null {
  if (origin === null) return null;
  return origin === "manual" ? "pin_adjusted" : "gps";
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
 * touched the pin or committed to the booking. An empty pickup is always
 * seeded from the fix, as before Part 24 (it cannot be booked empty).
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
