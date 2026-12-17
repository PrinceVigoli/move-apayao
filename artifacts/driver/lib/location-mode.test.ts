import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeTripArrived,
  KEEPALIVE_AFTER_MS,
  locationModeFor,
  locationOptionsFor,
  needsLocationRestart,
  locationPrecisionFor,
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

test("locationOptionsFor: arrived keeps BestForNavigation on the 5 s timer with no distance interval", () => {
  assert.deepEqual(locationOptionsFor("precise_arrived"), {
    accuracy: "bestForNavigation",
    timeInterval: 5000,
    distanceInterval: 0,
  });
});

test("locationOptionsFor: normal cadences are unchanged (battery)", () => {
  assert.deepEqual(locationOptionsFor("run"), { accuracy: "high", timeInterval: 5000, distanceInterval: 0 });
  assert.deepEqual(locationOptionsFor("idle"), { accuracy: "high", timeInterval: 15000, distanceInterval: 0 });
});

test("locationModeFor: precision wins over the cadence, otherwise the cadence", () => {
  assert.equal(locationModeFor({ cadence: "run", precision: "moving" }), "precise");
  assert.equal(locationModeFor({ cadence: "idle", precision: "moving" }), "precise");
  assert.equal(locationModeFor({ cadence: "run", precision: "arrived" }), "precise_arrived");
  assert.equal(locationModeFor({ cadence: "run", precision: "off" }), "run");
  assert.equal(locationModeFor({ cadence: "idle", precision: "off" }), "idle");
});

test("locationPrecisionFor: only signed in with active work known from this session", () => {
  const on = { signedIn: true, online: true, tripArrived: false };
  const trip = { ...NO_ACTIVE_WORK, trip: true };
  assert.equal(locationPrecisionFor({ ...on, work: trip }), "moving", "trip accepted / in_progress");
  assert.equal(locationPrecisionFor({ ...on, work: { ...NO_ACTIVE_WORK, run: true } }), "moving", "run boarding/on_route");
  assert.equal(locationPrecisionFor({ ...on, work: { ...NO_ACTIVE_WORK, walkUp: true } }), "moving", "open walk-up");
  assert.equal(locationPrecisionFor({ ...on, work: { ...NO_ACTIVE_WORK, sos: true } }), "off", "SOS alone keeps the normal cadence");
  assert.equal(locationPrecisionFor({ ...on, work: NO_ACTIVE_WORK }), "off", "online without a trip");
  assert.equal(locationPrecisionFor({ ...on, work: "unknown" }), "off", "never on a guess");
  assert.equal(locationPrecisionFor({ ...on, signedIn: false, work: trip }), "off", "signed out");
  assert.equal(locationPrecisionFor({ ...on, online: false, work: trip }), "off", "offline");
});

test("locationPrecisionFor: a trip in arrived is stationary (freshness over distance)", () => {
  const on = { signedIn: true, online: true, tripArrived: true };
  assert.equal(locationPrecisionFor({ ...on, work: { ...NO_ACTIVE_WORK, trip: true } }), "arrived");
  assert.equal(locationPrecisionFor({ ...on, work: NO_ACTIVE_WORK }), "off", "arrived flag without a trip");
  assert.equal(locationPrecisionFor({ ...on, work: "unknown" }), "off");
  assert.equal(locationPrecisionFor({ ...on, online: false, work: { ...NO_ACTIVE_WORK, trip: true } }), "off");
  // Moving again (in_progress) returns to the 10 m interval.
  assert.equal(locationPrecisionFor({ ...on, tripArrived: false, work: { ...NO_ACTIVE_WORK, trip: true } }), "moving");
  assert.equal(locationModeFor({ cadence: "run", precision: "arrived" }), "precise_arrived");
});

test("activeTripArrived: only a trip in arrived; unknown list is not arrived", () => {
  assert.equal(activeTripArrived([{ status: "completed" }, { status: "arrived" }]), true);
  for (const s of ["accepted", "in_progress", "matched", "completed", "cancelled"]) {
    assert.equal(activeTripArrived([{ status: s }]), false, s);
  }
  assert.equal(activeTripArrived(undefined), false);
});

test("needsLocationRestart: only a running task in another mode restarts (idempotent)", () => {
  assert.equal(needsLocationRestart({ running: false, startedMode: null, desired: "precise" }), false, "never starts on its own");
  assert.equal(needsLocationRestart({ running: true, startedMode: "precise", desired: "precise" }), false);
  assert.equal(needsLocationRestart({ running: true, startedMode: "run", desired: "precise" }), true);
  assert.equal(needsLocationRestart({ running: true, startedMode: "precise", desired: "precise_arrived" }), true, "arrive");
  assert.equal(needsLocationRestart({ running: true, startedMode: "precise_arrived", desired: "precise" }), true, "start trip");
  assert.equal(needsLocationRestart({ running: true, startedMode: "precise_arrived", desired: "precise_arrived" }), false);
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
