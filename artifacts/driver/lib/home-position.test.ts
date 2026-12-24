/** Where the Home map puts the driver, on duty or not (release 2, D05). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HOME_POSITION_MAX_AGE_MS,
  chooseHomePosition,
  isNewLocation,
  livePoint,
  newerFix,
  readHomeFix,
  type HomeFix,
  type HomeFixReader,
} from "./home-position";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const fix = (ageMs: number, lat = 18.2): HomeFix => ({ lat, lon: 121.4, at: NOW - ageMs });

test("the live position wins; else one up to 10 minutes old; else none", () => {
  assert.deepEqual(chooseHomePosition({ live: { lat: 1, lon: 2 }, saved: fix(0), now: NOW }), {
    point: { latitude: 1, longitude: 2 },
    source: "live",
  });
  assert.deepEqual(chooseHomePosition({ live: null, saved: fix(9 * MIN), now: NOW }), {
    point: { latitude: 18.2, longitude: 121.4 },
    source: "last",
  });
  assert.equal(HOME_POSITION_MAX_AGE_MS, 10 * MIN);
  assert.equal(chooseHomePosition({ live: null, saved: fix(10 * MIN), now: NOW }).source, "last");
  const none = { point: null, source: "none" };
  assert.deepEqual(chooseHomePosition({ live: null, saved: fix(10 * MIN + 1), now: NOW }), none);
  assert.deepEqual(chooseHomePosition({ live: null, saved: null, now: NOW }), none);
});

test("livePoint: an old position, or one from before location went off, does not say who is near", () => {
  const live = chooseHomePosition({ live: { lat: 1, lon: 2 }, saved: null, now: NOW });
  assert.deepEqual(livePoint(live, false), { latitude: 1, longitude: 2 });
  // The last one stays on the map, but the vehicle may be far from it by now.
  assert.equal(livePoint(live, true), null);
  assert.equal(livePoint(chooseHomePosition({ live: null, saved: fix(9 * MIN), now: NOW }), false), null);
  assert.equal(livePoint({ point: null, source: "none" }, false), null);
});

test("a location of unknown age is not called new; one that moved is, on duty or not", () => {
  const old = { lat: 1, lon: 1 };
  const moved = { lat: 1, lon: 2 };
  assert.equal(isNewLocation({ location: old, seen: null, isOnline: true }), true);
  // Left over from an earlier shift.
  assert.equal(isNewLocation({ location: old, seen: old, isOnline: false }), false);
  // A trip or run goes on after "Go offline": the location still moves.
  assert.equal(isNewLocation({ location: moved, seen: old, isOnline: false }), true);
  assert.equal(isNewLocation({ location: null, seen: old, isOnline: true }), false);
});

test("of two old positions the newer one is shown", () => {
  assert.equal(newerFix(fix(5 * MIN, 1), fix(2 * MIN, 2))?.lat, 2);
  assert.equal(newerFix(fix(1 * MIN, 1), fix(2 * MIN, 2))?.lat, 1);
  assert.equal(newerFix(null, fix(0, 3))?.lat, 3);
  assert.equal(newerFix(null, null), null);
});

/** A phone, with every question it was asked. */
function phone(over: Partial<HomeFixReader> = {}) {
  const calls: string[] = [];
  const base: HomeFixReader = {
    granted: async () => true,
    last: async () => null,
    current: async () => ({ lat: 9, lon: 9 }),
    now: () => NOW,
  };
  const all = { ...base, ...over };
  const reader: HomeFixReader = {
    granted: () => (calls.push("granted"), all.granted()),
    last: () => (calls.push("last"), all.last()),
    current: () => (calls.push("current"), all.current()),
    now: all.now,
  };
  return { reader, calls };
}

test("no permission: nothing is read", async () => {
  const p = phone({ granted: async () => false });
  assert.equal(await readHomeFix(p.reader), null);
  assert.deepEqual(p.calls, ["granted"]);
});

test("a recent last position is enough: no new fix is taken", async () => {
  const p = phone({ last: async () => fix(3 * MIN) });
  assert.deepEqual(await readHomeFix(p.reader), fix(3 * MIN));
  assert.deepEqual(p.calls, ["granted", "last"]);
});

test("too old, missing or unreadable: exactly one new fix", async () => {
  for (const last of [
    async () => fix(11 * MIN),
    async () => null,
    async () => {
      throw new Error("no provider");
    },
  ]) {
    const p = phone({ last });
    // Stamped with the phone's own time, so a wrong phone clock cannot make it "old".
    assert.deepEqual(await readHomeFix(p.reader), { lat: 9, lon: 9, at: NOW });
    assert.deepEqual(p.calls, ["granted", "last", "current"]);
  }
});

test("location switched off: no position, and no error", async () => {
  const p = phone({
    current: async () => {
      throw new Error("Location request failed due to unsatisfied device settings");
    },
  });
  assert.equal(await readHomeFix(p.reader), null);
});

test("wiring: the hook never asks for permission, never tracks, sends nothing", () => {
  const src = readFileSync(new URL("../hooks/useHomePosition.ts", import.meta.url), "utf8");
  assert.match(src, /getForegroundPermissionsAsync/);
  assert.match(src, /isNewLocation\(\{ location, seen: seen\.current, isOnline \}\)/);
  // Without this Android opens its own "turn on location" question.
  assert.match(src, /mayShowUserSettingsDialog: false/);
  assert.match(src, /Accuracy\.Balanced/);
  assert.doesNotMatch(src, /request\w*Permission|watchPosition|startLocationUpdates|startBackgroundLocation/);
  assert.doesNotMatch(src, /mutate|enqueuePoints|api-client-react/);
});
