import { TRACKER_SILENT_AFTER_MIN } from "./freshness";

/**
 * Pure health rules for hard-wired vehicle trackers (Part 8, race review A14).
 *
 * The SQL in lib/tracker-sweeper.ts and lib/iot-ingest.ts applies the same
 * rules at write time with DB time; these helpers are the tested definition
 * and are used for the admin tracker list.
 */

export { TRACKER_SILENT_AFTER_MIN };

/** gps_devices.protocol of e-trike hardware trackers fed by the Traccar bridge. */
export const TRACCAR_PROTOCOL = "traccar";

/** External supply below this voltage means the power was cut (opens `power_cut`). */
export const TRACKER_POWER_CUT_BELOW_V = 9.0;

/**
 * Hysteresis: an open `power_cut` alert closes only at or above this voltage,
 * so a supply hovering around 9 V doesn't open and close on every position.
 */
export const TRACKER_POWER_RESTORED_AT_V = 9.5;

const SILENT_AFTER_MS = TRACKER_SILENT_AFTER_MIN * 60_000;

export interface TrackerHealthInput {
  isActive: boolean;
  lastSeenAt: Date | null;
  createdAt: Date;
  lastExternalVoltage: number | null;
}

export interface TrackerHealth {
  silent: boolean;
  powerCut: boolean;
  neverReported: boolean;
}

/** Rule check for one device at `now` (pass DB time where it decides state). */
export function evaluateTrackerHealth(device: TrackerHealthInput, now: Date): TrackerHealth {
  if (!device.isActive) return { silent: false, powerCut: false, neverReported: false };
  const reference = device.lastSeenAt ?? device.createdAt;
  const silent = now.getTime() - reference.getTime() >= SILENT_AFTER_MS;
  const voltage = device.lastExternalVoltage;
  const powerCut = voltage != null && Number.isFinite(voltage) && voltage < TRACKER_POWER_CUT_BELOW_V;
  return { silent, powerCut, neverReported: device.lastSeenAt == null };
}

export type PowerAction = "open" | "close" | "hold";

/** What one voltage reading does to the `power_cut` alert, ignoring its current state. */
export function powerAction(voltage: number | null): PowerAction {
  if (voltage == null || !Number.isFinite(voltage)) return "hold";
  if (voltage < TRACKER_POWER_CUT_BELOW_V) return "open";
  if (voltage >= TRACKER_POWER_RESTORED_AT_V) return "close";
  return "hold";
}

/** Whether a `power_cut` alert is open after a reading, given whether it was open before. */
export function nextPowerState(open: boolean, voltage: number | null): boolean {
  const action = powerAction(voltage);
  if (action === "open") return true;
  if (action === "close") return false;
  return open;
}

/**
 * The time a health reading is stored under: its fix time, but never later
 * than now, so a future-skewed fix can't block correct readings after it.
 */
export function healthReadingTime(fixTime: Date, now: Date): Date {
  return fixTime.getTime() > now.getTime() ? now : fixTime;
}

/**
 * Health columns (voltage, battery, last_power_at) move forward only. A
 * buffered position delivered late must not overwrite a newer reading.
 */
export function shouldApplyHealth(lastPowerAt: Date | null, fixTime: Date, now: Date = fixTime): boolean {
  return lastPowerAt == null || healthReadingTime(fixTime, now).getTime() >= lastPowerAt.getTime();
}

export type TrackerStatus = "online" | "silent" | "power_cut" | "never_reported" | "inactive";

/**
 * The single status shown for a tracker. A silent tracker is shown as silent
 * even if its last reading also showed a power cut: it is the more urgent fact.
 */
export function trackerStatus(
  device: TrackerHealthInput,
  now: Date,
  hasOpenPowerCutAlert: boolean,
): TrackerStatus {
  if (!device.isActive) return "inactive";
  const health = evaluateTrackerHealth(device, now);
  if (health.neverReported) return "never_reported";
  if (health.silent) return "silent";
  if (health.powerCut || hasOpenPowerCutAlert) return "power_cut";
  return "online";
}
