import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACTIVE_WORK_MARKER_MAX_AGE_MS,
  KEEPALIVE_AFTER_MS,
  activeWorkLocationWanted,
  activeWorkMarkerLive,
  keepaliveFixMaySend,
  locationModeFor,
  locationOptionsFor,
  needsLocationRestart,
  preciseLocationWanted,
  stationaryKeepaliveDue,
  taskTickAction,
} from "./location-mode";
import { NO_ACTIVE_WORK } from "./driver-gates";

// Final review B-I1: active work is its own location reason (rule 15).
test("activeWorkLocationWanted: a trip, run or walk-up holds the task; unknown keeps what is held", () => {
  const base = { signedIn: true, suspended: false };
  assert.equal(activeWorkLocationWanted({ ...base, work: NO_ACTIVE_WORK }), false);
  for (const kind of ["trip", "run", "walkUp"] as const) {
    assert.equal(activeWorkLocationWanted({ ...base, work: { ...NO_ACTIVE_WORK, [kind]: true } }), true, kind);
  }
  // An SOS has its own reason.
  assert.equal(activeWorkLocationWanted({ ...base, work: { ...NO_ACTIVE_WORK, sos: true } }), false);
  assert.equal(activeWorkLocationWanted({ ...base, work: "unknown" }), null);
  assert.equal(activeWorkLocationWanted({ signedIn: false, suspended: false, work: { ...NO_ACTIVE_WORK, trip: true } }), false);
  assert.equal(activeWorkLocationWanted({ signedIn: true, suspended: true, work: { ...NO_ACTIVE_WORK, trip: true } }), false);
});

test("taskTickAction: a saved or held active-work reason keeps the pings after going offline", () => {
  const off = { sosOpen: false, shiftSaved: false, shiftHeldHere: false };
  assert.equal(taskTickAction(off), "stop");
  assert.equal(taskTickAction({ ...off, activeWorkSaved: true }), "dispatch");
  assert.equal(taskTickAction({ ...off, activeWorkHeldHere: true }), "dispatch");
  assert.equal(taskTickAction({ ...off, sosOpen: true, activeWorkSaved: true }), "dispatch");
  assert.equal(taskTickAction({ ...off, sosOpen: true }), "sos_only");
});

test("activeWorkMarkerLive: honoured for 3 hours, never for junk or a future time", () => {
  const now = 1_800_000_000_000;
  assert.equal(activeWorkMarkerLive(null, now), false);
  assert.equal(activeWorkMarkerLive("abc", now), false);
  assert.equal(activeWorkMarkerLive(String(now - 1000), now), true);
  assert.equal(activeWorkMarkerLive(String(now - ACTIVE_WORK_MARKER_MAX_AGE_MS), now), true);
  assert.equal(activeWorkMarkerLive(String(now - ACTIVE_WORK_MARKER_MAX_AGE_MS - 1), now), false);
  assert.equal(activeWorkMarkerLive(String(now + 60_000), now), false);
});

test("wiring: go-offline keeps the trail for active work, the Home toggle is blocked, the foreground path queues", () => {
  const ctx = readFileSync(new URL("../contexts/DriverStatusContext.tsx", import.meta.url), "utf8");
  assert.match(ctx, /stopBroadcasting\(\{ keepForActiveWork: true \}\)/);
  assert.match(ctx, /setActiveWorkLocationReason\(activeWorkWanted\)/);
  // Race review B5: the foreground watch queues, sends, then flushes.
  assert.match(ctx, /enqueuePoints\(\[point\]\)[\s\S]{0,200}mutateAsync\(\{ data: point \}\)[\s\S]{0,120}flushLocationQueue\(\)/);
  const task = readFileSync(new URL("./location-task.ts", import.meta.url), "utf8");
  assert.match(task, /activeWorkSaved: await activeWorkSaved\(\)/);
  assert.match(task, /activeWorkHeldHere: reasons\.has\("activeWork"\)/);
  const home = readFileSync(new URL("../app/(tabs)/index.tsx", import.meta.url), "utf8");
  assert.match(home, /disabled=\{toggling \|\| offlineBlocked\}/);
});

test("locationOptionsFor: precise is BestForNavigation on the 5 s timer with no distance interval", () => {
  // Fix round 1 (I1): a distance interval would stop updates while a vehicle
  // stands still (e-jeep boarding, long stops, a trike waiting at pickup).
  assert.deepEqual(locationOptionsFor("precise"), {
    accuracy: "bestForNavigation",
    timeInterval: 5000,
    distanceInterval: 0,
  });
});

test("locationOptionsFor: every mode reports on a timer (stationary vehicles stay fresh)", () => {
  for (const mode of ["precise", "run", "idle"] as const) {
    assert.equal(locationOptionsFor(mode).distanceInterval, 0, mode);
  }
});

test("locationOptionsFor: normal cadences are unchanged (battery)", () => {
  assert.deepEqual(locationOptionsFor("run"), { accuracy: "high", timeInterval: 5000, distanceInterval: 0 });
  assert.deepEqual(locationOptionsFor("idle"), { accuracy: "high", timeInterval: 15000, distanceInterval: 0 });
});

test("locationModeFor: precise wins over the cadence, otherwise the cadence", () => {
  assert.equal(locationModeFor({ cadence: "run", precise: true }), "precise");
  assert.equal(locationModeFor({ cadence: "idle", precise: true }), "precise");
  assert.equal(locationModeFor({ cadence: "run", precise: false }), "run");
  assert.equal(locationModeFor({ cadence: "idle", precise: false }), "idle");
});

test("preciseLocationWanted: only signed in and online, with active work known from this session", () => {
  const on = { signedIn: true, online: true };
  const trip = { ...NO_ACTIVE_WORK, trip: true };
  assert.equal(preciseLocationWanted({ ...on, work: trip }), true, "trip accepted, arrived or in_progress");
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, run: true } }), true, "run boarding/on_route");
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, walkUp: true } }), true, "open walk-up");
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, sos: true } }), false, "SOS alone keeps the normal cadence");
  assert.equal(preciseLocationWanted({ ...on, work: NO_ACTIVE_WORK }), false, "online without a trip");
  assert.equal(preciseLocationWanted({ ...on, work: "unknown" }), false, "never on a guess");
  assert.equal(preciseLocationWanted({ ...on, signedIn: false, work: trip }), false, "signed out");
  assert.equal(preciseLocationWanted({ ...on, online: false, work: trip }), false, "offline");
});

test("needsLocationRestart: only a running task in another mode restarts (idempotent)", () => {
  assert.equal(needsLocationRestart({ running: false, startedMode: null, desired: "precise" }), false, "never starts on its own");
  assert.equal(needsLocationRestart({ running: true, startedMode: "precise", desired: "precise" }), false);
  assert.equal(needsLocationRestart({ running: true, startedMode: "run", desired: "precise" }), true);
  assert.equal(needsLocationRestart({ running: true, startedMode: "precise", desired: "run" }), true);
  assert.equal(needsLocationRestart({ running: true, startedMode: "idle", desired: "run" }), true);
  // Running but started by an earlier process (mode unknown): restart once so
  // the options are known.
  assert.equal(needsLocationRestart({ running: true, startedMode: null, desired: "run" }), true);
});

test("stationaryKeepaliveDue: only in precise mode, after 45 s without a fix", () => {
  const now = 1_000_000;
  assert.equal(KEEPALIVE_AFTER_MS, 45_000);
  assert.equal(stationaryKeepaliveDue({ precise: true, lastFixAtMs: now - 45_001, nowMs: now }), true);
  assert.equal(stationaryKeepaliveDue({ precise: true, lastFixAtMs: now - 10_000, nowMs: now }), false);
  assert.equal(stationaryKeepaliveDue({ precise: true, lastFixAtMs: null, nowMs: now }), true);
  assert.equal(stationaryKeepaliveDue({ precise: false, lastFixAtMs: null, nowMs: now }), false);
});

test("keepaliveFixMaySend: a fix landing after offline, sign-out or cleanup is dropped", () => {
  assert.equal(keepaliveFixMaySend({ cancelled: false, signedIn: true, online: true }), true);
  assert.equal(keepaliveFixMaySend({ cancelled: true, signedIn: true, online: true }), false, "precise ended / unmounted");
  assert.equal(keepaliveFixMaySend({ cancelled: false, signedIn: false, online: true }), false, "signed out");
  assert.equal(keepaliveFixMaySend({ cancelled: false, signedIn: true, online: false }), false, "went offline");
});
