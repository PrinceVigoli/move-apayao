/**
 * Pure helpers for the trike booking flow's terminals (Part 11 / Part 22).
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

export interface TerminalLike {
  id: number;
  name: string;
  lat: number;
  lon: number;
  radiusM: number;
  waitingCount: number;
  waitingByClass?: { ctrike: number; etrike: number };
}

export type TerminalClassFilter = "any" | "etrike" | "ctrike";

export interface PickupFix {
  lat: number;
  lon: number;
  /** Horizontal accuracy in metres as reported by the device. Null = unknown. */
  accuracyM: number | null | undefined;
  /** When the fix was taken (ms since epoch). Null = unknown. */
  fixedAtMs: number | null | undefined;
}

export interface NearestTerminalOptions {
  nowMs: number;
  /** When the terminal list was fetched from the server, in THIS session. */
  terminalsFetchedAtMs: number | null | undefined;
  /** Worse (larger) accuracy than this disables the default. */
  maxAccuracyM?: number;
  /** Older fix than this disables the default. */
  maxFixAgeMs?: number;
  /** Older terminal list than this disables the default. */
  maxTerminalsAgeMs?: number;
}

export const DEFAULT_MAX_ACCURACY_M = 50;
export const DEFAULT_MAX_FIX_AGE_MS = 60_000;
export const DEFAULT_MAX_TERMINALS_AGE_MS = 120_000;

const EARTH_RADIUS_M = 6_371_000;

export function distanceMeters(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The nearest terminal the passenger is standing inside, or null.
 *
 * Returns null (so the caller keeps the existing confirm-pin behaviour) when
 * the terminal list was not fetched recently in this session, the fix is
 * unknown, stale or inaccurate, or no terminal's radius contains the fix.
 * Never reads any persisted cache: the caller passes the fetch time of a
 * request made in this session.
 */
export function nearestTerminalForPickup<T extends TerminalLike>(
  terminals: readonly T[] | null | undefined,
  fix: PickupFix,
  opts: NearestTerminalOptions,
): { terminal: T; distanceM: number } | null {
  const maxAccuracy = opts.maxAccuracyM ?? DEFAULT_MAX_ACCURACY_M;
  const maxFixAge = opts.maxFixAgeMs ?? DEFAULT_MAX_FIX_AGE_MS;
  const maxTerminalsAge = opts.maxTerminalsAgeMs ?? DEFAULT_MAX_TERMINALS_AGE_MS;

  if (!terminals || terminals.length === 0) return null;
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return null;

  const fetchedAt = opts.terminalsFetchedAtMs;
  if (fetchedAt == null || !Number.isFinite(fetchedAt) || fetchedAt <= 0) return null;
  const listAge = opts.nowMs - fetchedAt;
  if (listAge < 0 || listAge > maxTerminalsAge) return null;

  const acc = fix.accuracyM;
  if (acc == null || !Number.isFinite(acc) || acc < 0 || acc > maxAccuracy) return null;

  const fixedAt = fix.fixedAtMs;
  if (fixedAt == null || !Number.isFinite(fixedAt)) return null;
  const fixAge = opts.nowMs - fixedAt;
  if (fixAge < 0 || fixAge > maxFixAge) return null;

  let best: { terminal: T; distanceM: number } | null = null;
  for (const terminal of terminals) {
    if (!Number.isFinite(terminal.lat) || !Number.isFinite(terminal.lon)) continue;
    const d = distanceMeters(fix, terminal);
    if (d > terminal.radiusM) continue;
    if (best === null || d < best.distanceM) best = { terminal, distanceM: d };
  }
  return best;
}

/** Number of trikes waiting for the class the passenger asked for. */
export function waitingFor(
  terminal: TerminalLike,
  vehicleClass: TerminalClassFilter,
): number {
  if (vehicleClass === "any" || !terminal.waitingByClass) {
    return terminal.waitingCount;
  }
  return terminal.waitingByClass[vehicleClass];
}

/** "1 trike" / "3 trikes"; names the class when one is chosen. */
function waitingTrikes(terminal: TerminalLike, vehicleClass: TerminalClassFilter): string {
  const n = waitingFor(terminal, vehicleClass);
  const noun =
    vehicleClass === "any"
      ? "trike"
      : vehicleClass === "etrike"
        ? "e-trike"
        : "c-trike";
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** "1 trike waiting" / "3 trikes waiting". */
export function waitingLabel(
  terminal: TerminalLike,
  vehicleClass: TerminalClassFilter,
): string {
  return `${waitingTrikes(terminal, vehicleClass)} waiting`;
}

/** Spoken label for a map marker. */
export function terminalAccessibilityLabel(
  terminal: TerminalLike,
  vehicleClass: TerminalClassFilter,
): string {
  return `${terminal.name} terminal, ${waitingLabel(terminal, vehicleClass)}`;
}

/** The words above a terminal's pin; none when no trike waits there. */
export function terminalBadge(terminal: TerminalLike, vehicleClass: TerminalClassFilter): string {
  return waitingFor(terminal, vehicleClass) > 0 ? `Terminal: ${waitingTrikes(terminal, vehicleClass)}` : "";
}

/** Said in the booking sheet while the pickup is the terminal it was set to. */
export function terminalPickupNote(terminal: TerminalLike, vehicleClass: TerminalClassFilter): string {
  const waiting = waitingFor(terminal, vehicleClass) > 0 ? ` · ${waitingLabel(terminal, vehicleClass)}` : "";
  return `Pickup set to ${terminal.name} terminal${waiting}. Move the pin to change it.`;
}

export interface TerminalDefaultGate {
  /** The default was already applied this booking session. */
  alreadyApplied: boolean;
  /** The passenger moved, searched or cleared the pickup. */
  pinTouched: boolean;
  /**
   * The passenger committed to the booking: Book was tapped, a booking
   * request is in flight, or a destination is set and a fare preview shown.
   */
  committed: boolean;
}

/** Whether the terminal default may still be applied. Applies at most once. */
export function mayApplyTerminalDefault(g: TerminalDefaultGate): boolean {
  return !g.alreadyApplied && !g.pinTouched && !g.committed;
}
