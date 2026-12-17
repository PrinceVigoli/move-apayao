import { test } from "node:test";
import assert from "node:assert/strict";
import {
  KEEPALIVE_AFTER_MS,
  locationModeFor,
  locationOptionsFor,
  needsLocationRestart,
  preciseLocationWanted,
  stationaryKeepaliveDue,
} from "./location-mode";
import { NO_ACTIVE_WORK } from "./driver-gates";

test("locationOptionsFor: precise is BestForNavigation, 10 m plus the 5 s cadence (Part 24)", () => {
  assert.deepEqual(locationOptionsFor("precise"), {
    accuracy: "bestForNavigation",
    timeInterval: 5000,
    distanceInterval: 10,
  });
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

test("preciseLocationWanted: only signed in with active work known from this session", () => {
  const on = { signedIn: true, online: true };
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, trip: true } }), true, "trip accepted..in_progress");
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, run: true } }), true, "run boarding/on_route");
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, walkUp: true } }), true, "open walk-up");
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, sos: true } }), false, "SOS alone keeps the normal cadence");
  assert.equal(preciseLocationWanted({ ...on, work: NO_ACTIVE_WORK }), false, "online without a trip");
  assert.equal(preciseLocationWanted({ ...on, work: "unknown" }), false, "never on a guess");
  assert.equal(preciseLocationWanted({ signedIn: false, online: true, work: { ...NO_ACTIVE_WORK, trip: true } }), false, "signed out");
  assert.equal(preciseLocationWanted({ signedIn: true, online: false, work: { ...NO_ACTIVE_WORK, trip: true } }), false, "offline");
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
