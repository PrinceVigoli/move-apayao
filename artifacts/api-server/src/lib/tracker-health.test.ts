import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TRACKER_ALERT_KINDS } from "@workspace/db/schema";
import {
  TRACKER_POWER_CUT_BELOW_V,
  TRACKER_POWER_RESTORED_AT_V,
  TRACKER_SILENT_AFTER_MIN,
  evaluateTrackerHealth,
  healthReadingTime,
  nextPowerState,
  powerAction,
  shouldApplyHealth,
  trackerStatus,
  type TrackerHealthInput,
} from "./tracker-health";
import { TRACKER_SILENT_AFTER_MIN as FRESHNESS_TRACKER_SILENT_AFTER_MIN } from "./freshness";

const NOW = new Date("2026-12-15T04:00:00.000Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

function device(overrides: Partial<TrackerHealthInput> = {}): TrackerHealthInput {
  return {
    isActive: true,
    lastSeenAt: minutesAgo(1),
    createdAt: minutesAgo(24 * 60),
    lastExternalVoltage: 12.6,
    ...overrides,
  };
}

test("the thresholds are the Part 8 / A14 values", () => {
  assert.equal(TRACKER_SILENT_AFTER_MIN, 30);
  assert.equal(TRACKER_POWER_CUT_BELOW_V, 9.0);
  assert.equal(TRACKER_POWER_RESTORED_AT_V, 9.5);
  // C4: freshness thresholds live in lib/freshness.ts; tracker-health re-exports it.
  assert.equal(TRACKER_SILENT_AFTER_MIN, FRESHNESS_TRACKER_SILENT_AFTER_MIN);
});

test("rules 2/3: alert kinds and the one-open-alert index match the migration", () => {
  assert.deepEqual([...TRACKER_ALERT_KINDS], ["silent", "power_cut"]);
  const migration = readFileSync(
    new URL("../../../../lib/db/drizzle/0009_tracker_alerts.sql", import.meta.url),
    "utf8",
  );
  assert.match(migration, /CHECK \("tracker_alerts"\."kind" in \('silent', 'power_cut'\)\)/);
  assert.match(
    migration,
    /CREATE UNIQUE INDEX "tracker_alerts_open_device_kind_idx" ON "tracker_alerts" USING btree \("device_id","kind"\) WHERE "tracker_alerts"\."ended_at" is null/,
  );
});

test("a tracker last seen exactly 30 min ago is silent; 29 min is not", () => {
  assert.equal(evaluateTrackerHealth(device({ lastSeenAt: minutesAgo(30) }), NOW).silent, true);
  assert.equal(evaluateTrackerHealth(device({ lastSeenAt: minutesAgo(29) }), NOW).silent, false);
});

test("a never-seen device is silent only once it is older than the threshold", () => {
  const fresh = evaluateTrackerHealth(device({ lastSeenAt: null, createdAt: minutesAgo(5) }), NOW);
  assert.equal(fresh.silent, false);
  assert.equal(fresh.neverReported, true);
  const old = evaluateTrackerHealth(device({ lastSeenAt: null, createdAt: minutesAgo(31) }), NOW);
  assert.equal(old.silent, true);
  assert.equal(old.neverReported, true);
});

test("power is cut below 9.0 V, not at 9.0 V, and unknown when the voltage is null", () => {
  assert.equal(evaluateTrackerHealth(device({ lastExternalVoltage: 8.9 }), NOW).powerCut, true);
  assert.equal(evaluateTrackerHealth(device({ lastExternalVoltage: 9.0 }), NOW).powerCut, false);
  assert.equal(evaluateTrackerHealth(device({ lastExternalVoltage: null }), NOW).powerCut, false);
});

test("an inactive device is never flagged", () => {
  const health = evaluateTrackerHealth(
    device({ isActive: false, lastSeenAt: null, createdAt: minutesAgo(10_000), lastExternalVoltage: 0 }),
    NOW,
  );
  assert.deepEqual(health, { silent: false, powerCut: false, neverReported: false });
});

test("A14 hysteresis: open below 9.0 V, hold between, close at or above 9.5 V", () => {
  // Closed alert.
  assert.equal(nextPowerState(false, 8.9), true);
  assert.equal(nextPowerState(false, 9.0), false);
  assert.equal(nextPowerState(false, 9.2), false);
  // Open alert: 8.9 and 9.2 keep it open, 9.5 closes it.
  assert.equal(nextPowerState(true, 8.9), true);
  assert.equal(nextPowerState(true, 9.2), true);
  assert.equal(nextPowerState(true, 9.49), true);
  assert.equal(nextPowerState(true, 9.5), false);
  // No reading keeps whatever state there was.
  assert.equal(nextPowerState(true, null), true);
  assert.equal(nextPowerState(false, null), false);
});

test("powerAction maps a reading to open / hold / close", () => {
  assert.equal(powerAction(8.9), "open");
  assert.equal(powerAction(9.0), "hold");
  assert.equal(powerAction(9.2), "hold");
  assert.equal(powerAction(9.5), "close");
  assert.equal(powerAction(null), "hold");
  assert.equal(powerAction(Number.NaN), "hold");
});

test("A14 out-of-order positions: health applies only from a fix at or after the last one", () => {
  const last = new Date("2026-12-15T03:00:00.000Z");
  assert.equal(shouldApplyHealth(null, last), true);
  assert.equal(shouldApplyHealth(last, new Date(last.getTime())), true);
  assert.equal(shouldApplyHealth(last, new Date(last.getTime() + 1)), true);
  assert.equal(shouldApplyHealth(last, new Date(last.getTime() - 1)), false);
});

test("a future-skewed fix is stored as now, so it can't block later correct readings", () => {
  const future = new Date(NOW.getTime() + 4 * 60_000);
  assert.equal(healthReadingTime(future, NOW).toISOString(), NOW.toISOString());
  assert.equal(healthReadingTime(minutesAgo(1), NOW).toISOString(), minutesAgo(1).toISOString());
  // Stored as NOW (not NOW+4 min): a correct reading 1 min later still applies.
  const stored = healthReadingTime(future, NOW);
  const later = new Date(NOW.getTime() + 60_000);
  assert.equal(shouldApplyHealth(stored, later, later), true);
  // A future fix compared at `now` is clamped too.
  assert.equal(shouldApplyHealth(NOW, future, NOW), true);
  assert.equal(shouldApplyHealth(NOW, minutesAgo(1), NOW), false);
});

test("trackerStatus: inactive, never reported, silent, power cut, online", () => {
  assert.equal(trackerStatus(device({ isActive: false }), NOW, false), "inactive");
  assert.equal(trackerStatus(device({ lastSeenAt: null, createdAt: minutesAgo(5) }), NOW, false), "never_reported");
  assert.equal(trackerStatus(device({ lastSeenAt: null, createdAt: minutesAgo(90) }), NOW, false), "never_reported");
  assert.equal(trackerStatus(device({ lastSeenAt: minutesAgo(45) }), NOW, false), "silent");
  assert.equal(trackerStatus(device({ lastExternalVoltage: 8.0 }), NOW, false), "power_cut");
  // Hysteresis: 9.2 V with an alert still open shows as a power cut.
  assert.equal(trackerStatus(device({ lastExternalVoltage: 9.2 }), NOW, true), "power_cut");
  assert.equal(trackerStatus(device({ lastExternalVoltage: 9.2 }), NOW, false), "online");
  assert.equal(trackerStatus(device(), NOW, false), "online");
});
