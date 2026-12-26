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
 * `precise`: during active work (a trip accepted, arrived or in_progress, an
 * open walk-up, a run boarding or on_route). Otherwise the cadence, for
 * battery.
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
    // BestForNavigation on the 5 s timer, with NO distance interval (fix
    // round 1, I1). A distance interval stops updates while the vehicle
    // stands still (Android's minimum update distance, iOS's distance
    // filter): an e-jeep boarding at the terminal, a long stop on the road,
    // or a trike waiting at the pickup would go stale once the phone is
    // locked. The 5 s timer already gives curve points at trike and e-jeep
    // speeds and bounds the battery cost.
    return { accuracy: "bestForNavigation", timeInterval: CADENCE_MS.run, distanceInterval: 0 };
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

/** Why the background location task is running (rule 15, review B6). */
export type LocationReason = "shift" | "activeWork" | "sos";

/**
 * The background location task runs while ANY reason holds: an online shift,
 * active work, or an open SOS (ref-counted). A feature only drops its own
 * reason; the task stops when none is left, so going offline or a gate never
 * cuts an SOS trail.
 */
export function locationTaskShouldRun(reasons: { shift: boolean; activeWork: boolean; sos: boolean }): boolean {
  return reasons.shift || reasons.activeWork || reasons.sos;
}

export type SosNoticeKey = "none" | "sos" | "sos_shift";

/**
 * Which SOS notification text the task should show (Task 44 fix round 3):
 * "none" (shift or navigation text), "sos" (SOS, off shift) or "sos_shift"
 * (SOS on shift; its body also mentions passengers). A change of key means a
 * restart (foreground only); a navigation leg change under an SOS is not one.
 */
export function sosNoticeKey(reasons: { sos: boolean; shift: boolean }): SosNoticeKey {
  if (!reasons.sos) return "none";
  return reasons.shift ? "sos_shift" : "sos";
}

/**
 * What one background task tick does (review I2). The task runs in whatever
 * JS runtime the OS gives it (the app's, or a headless one after a kill),
 * so it decides from stored state, not from this runtime's reasons alone:
 * - "dispatch": on shift; the normal pings (plus the SOS when one is open).
 * - "sos_only": an SOS is open off shift; SOS sends only (C16).
 * - "stop": no SOS and no shift anywhere: stop the task, so an off-duty
 *   driver is never tracked or published after an SOS closes.
 * `shiftHeldHere`: this runtime is starting a shift whose key is not saved
 * yet (go-online starts the task just before it saves the key).
 * `activeWorkSaved` / `activeWorkHeldHere` (final review B-I1, rule 15): a
 * trip, run or walk-up is active, so its trail continues even after the
 * driver went offline. "dispatch" here only means the normal pings; the
 * server never puts an unavailable driver back into the dispatch pool.
 */
export function taskTickAction(state: {
  sosOpen: boolean;
  shiftSaved: boolean;
  shiftHeldHere: boolean;
  activeWorkSaved?: boolean;
  activeWorkHeldHere?: boolean;
}): "dispatch" | "sos_only" | "stop" {
  if (state.shiftSaved || state.shiftHeldHere) return "dispatch";
  if (state.activeWorkSaved || state.activeWorkHeldHere) return "dispatch";
  return state.sosOpen ? "sos_only" : "stop";
}

/**
 * The stored active-work marker (final review B-I1) is honoured by a headless
 * tick for this long after it was written. It is rewritten while the app
 * runs and the work goes on, and cleared when the work ends; the limit only
 * stops a marker orphaned by an app kill from tracking an off-duty driver
 * forever.
 */
export const ACTIVE_WORK_MARKER_MAX_AGE_MS = 3 * 60 * 60 * 1000;

/** Whether a stored active-work marker (ms epoch as text) is still live. */
export function activeWorkMarkerLive(raw: string | null, nowMs: number): boolean {
  if (!raw) return false;
  const at = Number(raw);
  if (!Number.isFinite(at)) return false;
  return nowMs - at >= 0 && nowMs - at <= ACTIVE_WORK_MARKER_MAX_AGE_MS;
}

/**
 * Whether the driver's active work holds the location task (final review
 * B-I1): signed in, not suspended (a deferred gate never suspends active
 * work), and a trip, run or walk-up known from data fetched this session.
 * An SOS has its own reason. Null while the work is not known yet: keep what
 * is held (never drop a trail on a guess, never start one on one either).
 */
export function activeWorkLocationWanted(state: {
  signedIn: boolean;
  suspended: boolean;
  work: DriverActiveWork | "unknown";
}): boolean | null {
  if (!state.signedIn || state.suspended) return false;
  if (state.work === "unknown") return null;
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
 * Backstop while online: if no fix was sent for this long (the OS delayed or
 * dropped updates, or the phone has no "Allow all the time" and the vehicle
 * stands), the app sends a one-off fix. The arrival and no-show checks want
 * one of the last 2 minutes, and ride requests go only to drivers whose
 * position is not older than 3 minutes.
 */
export const KEEPALIVE_AFTER_MS = 45_000;

export function stationaryKeepaliveDue(state: { sentAtMs: (number | null)[]; nowMs: number }): boolean {
  // A time after now does not count: the phone's clock was put back since then.
  return !state.sentAtMs.some((t) => t !== null && t <= state.nowMs && state.nowMs - t <= KEEPALIVE_AFTER_MS);
}

/**
 * Whether a keepalive fix that just arrived may still be sent: the effect
 * that asked for it is still live (not cleaned up) and the driver is still
 * signed in and online. A fix landing after going offline or signing out is
 * dropped (fix round 1, M1).
 */
export function keepaliveFixMaySend(state: {
  cancelled: boolean;
  signedIn: boolean;
  online: boolean;
}): boolean {
  return !state.cancelled && state.signedIn && state.online;
}

export const LATE_POSITION_MS = 30_000;

/**
 * Whether a position waited on the phone and comes after newer ones (without
 * the notification of the shift Android hands them over only when it has
 * time). The live address takes each for the newest: the vehicle would jump
 * back. Never two in a row: then it is a clock. The time comes from the phone
 * or from the satellites, and the phone's can be wrong or be put right.
 */
export function positionIsLate(state: {
  takenAtMs: number;
  newestAtMs: number | null;
  nowMs: number;
  lastWasLate: boolean;
}): boolean {
  return (
    !state.lastWasLate &&
    state.newestAtMs !== null &&
    state.takenAtMs < state.newestAtMs &&
    state.nowMs - state.takenAtMs > LATE_POSITION_MS
  );
}
