/**
 * Which options the background location task runs with (Part 24).
 *
 * Kept free of React Native and expo imports so it can be unit tested with
 * node:test; lib/location-task.ts maps `accuracy` to expo-location's enum.
 */
import { type DriverActiveWork } from "./driver-gates";

/**
 * How often the position is sent without active work: `run` (5 s) for trikes
 * and while an e-jeep run is boarding or on the road, `idle` (15 s) for an
 * e-jeep with no run. Set by the e-jeep operator panel.
 */
export type LocationCadence = "run" | "idle";

/**
 * `precise`: during a trip (accepted, arrived, in_progress), an open walk-up
 * or a run (boarding, on_route), so the measured distance gets points on
 * curves. Otherwise the cadence, for battery.
 */
export type LocationMode = LocationCadence | "precise";

export interface LocationOptions {
  accuracy: "high" | "bestForNavigation";
  timeInterval: number;
  distanceInterval: number;
}

const CADENCE_MS: Record<LocationCadence, number> = { run: 5000, idle: 15000 };

/** The location-update options for a mode. */
export function locationOptionsFor(mode: LocationMode): LocationOptions {
  if (mode === "precise") {
    // BestForNavigation with a 10 m distance interval plus the existing 5 s
    // time cadence (Part 24).
    return { accuracy: "bestForNavigation", timeInterval: CADENCE_MS.run, distanceInterval: 10 };
  }
  // On a timer, not on movement: a parked e-jeep (e.g. waiting at ASC for its
  // departure) must keep reporting, or the server treats its position as
  // stale after 3 minutes and passengers stop seeing it.
  return { accuracy: "high", timeInterval: CADENCE_MS[mode], distanceInterval: 0 };
}

export function locationModeFor(state: { cadence: LocationCadence; precise: boolean }): LocationMode {
  return state.precise ? "precise" : state.cadence;
}

/**
 * Whether the precise mode applies: signed in, online, and active work known
 * from data fetched this session (rule 16). An open SOS alone keeps the
 * normal cadence; it has no distance to measure.
 */
export function preciseLocationWanted(state: {
  signedIn: boolean;
  online: boolean;
  work: DriverActiveWork | "unknown";
}): boolean {
  if (!state.signedIn || !state.online || state.work === "unknown") return false;
  return state.work.trip || state.work.run || state.work.walkUp;
}

/**
 * Whether a mode change must restart the location updates. Never starts them
 * (only startBackgroundLocation does), and a task already in the desired
 * mode is left alone, so repeated calls are idempotent.
 */
export function needsLocationRestart(state: {
  running: boolean;
  startedMode: LocationMode | null;
  desired: LocationMode;
}): boolean {
  return state.running && state.startedMode !== state.desired;
}

/**
 * The precise mode's 10 m distance interval stops updates while the vehicle
 * stands still (Android's minimum update distance, iOS's distance filter).
 * A driver waiting at the pickup must still report a fresh position for the
 * arrival and no-show checks (2 min freshness), so the app sends a one-off
 * fix after this long without one.
 */
export const KEEPALIVE_AFTER_MS = 45_000;

export function stationaryKeepaliveDue(state: {
  precise: boolean;
  lastFixAtMs: number | null;
  nowMs: number;
}): boolean {
  if (!state.precise) return false;
  if (state.lastFixAtMs === null) return true;
  return state.nowMs - state.lastFixAtMs > KEEPALIVE_AFTER_MS;
}
