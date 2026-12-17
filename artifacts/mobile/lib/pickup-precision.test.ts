import { test } from "node:test";
import assert from "node:assert/strict";
import {
  APPROXIMATE_ACCURACY_M,
  FIRST_FIX_TIMEOUT_MS,
  FIX_WATCH_MS,
  fixWatchDeadline,
  MAX_PICKUP_ACCURACY_M,
  STREET_ZOOM_DELTA,
  betterFix,
  needsPinConfirm,
  pickupAccuracyForRequest,
  pickupSourceFor,
  shouldFollowGpsFix,
  type PickupOrigin,
} from "./pickup-precision";

test("Part 24 values", () => {
  assert.equal(STREET_ZOOM_DELTA, 0.003);
  assert.equal(APPROXIMATE_ACCURACY_M, 50);
  assert.equal(FIX_WATCH_MS, 10_000);
  assert.equal(MAX_PICKUP_ACCURACY_M, 10_000);
});

test("fixWatchDeadline: wait up to 20 s for a first fix, then improve for 10 s from it", () => {
  assert.equal(FIRST_FIX_TIMEOUT_MS, 20_000);
  const start = 1_000_000;
  assert.deepEqual(fixWatchDeadline({ startedAtMs: start, firstFixAtMs: null }), {
    atMs: start + 20_000,
    kind: "first_fix_timeout",
  });
  // A slow cold start: a first fix at 14 s still gets its full 10 s window.
  assert.deepEqual(fixWatchDeadline({ startedAtMs: start, firstFixAtMs: start + 14_000 }), {
    atMs: start + 24_000,
    kind: "window_end",
  });
  assert.deepEqual(fixWatchDeadline({ startedAtMs: start, firstFixAtMs: start + 500 }), {
    atMs: start + 10_500,
    kind: "window_end",
  });
});

test("pickupSourceFor: the device fix and the terminal default are gps, a manual pick is pin_adjusted", () => {
  assert.equal(pickupSourceFor("gps"), "gps");
  // The API enum has no terminal value; the terminal default is derived
  // from the GPS fix with no passenger input, so it reports gps.
  assert.equal(pickupSourceFor("terminal"), "gps");
  assert.equal(pickupSourceFor("manual"), "pin_adjusted");
  assert.equal(pickupSourceFor(null), null);
});

test("needsPinConfirm: a gps pickup worse than 50 m needs a confirm", () => {
  const base = { origin: "gps" as PickupOrigin, confirmed: false };
  assert.equal(needsPinConfirm({ ...base, accuracyM: 50 }), false, "exactly 50 m is fine");
  assert.equal(needsPinConfirm({ ...base, accuracyM: 12 }), false);
  assert.equal(needsPinConfirm({ ...base, accuracyM: 50.1 }), true);
  assert.equal(needsPinConfirm({ ...base, accuracyM: 140 }), true);
  assert.equal(needsPinConfirm({ ...base, accuracyM: null }), true, "unknown accuracy is approximate");
  assert.equal(needsPinConfirm({ ...base, accuracyM: Number.NaN }), true);
});

test("needsPinConfirm: a confirm, a manual pin or a terminal default clears it", () => {
  assert.equal(needsPinConfirm({ origin: "gps", accuracyM: 140, confirmed: true }), false);
  assert.equal(needsPinConfirm({ origin: "manual", accuracyM: 140, confirmed: false }), false);
  assert.equal(needsPinConfirm({ origin: "terminal", accuracyM: 140, confirmed: false }), false);
  assert.equal(needsPinConfirm({ origin: null, accuracyM: 140, confirmed: false }), false, "no pickup yet");
});

test("pickupAccuracyForRequest: rounds, clamps to the API range, null when unknown", () => {
  assert.equal(pickupAccuracyForRequest(12.4), 12.4);
  assert.equal(pickupAccuracyForRequest(0), 0);
  assert.equal(pickupAccuracyForRequest(25_000), 10_000);
  assert.equal(pickupAccuracyForRequest(-1), null);
  assert.equal(pickupAccuracyForRequest(null), null);
  assert.equal(pickupAccuracyForRequest(undefined), null);
  assert.equal(pickupAccuracyForRequest(Number.POSITIVE_INFINITY), null);
  assert.equal(pickupAccuracyForRequest(12.345), 12.3);
});

test("betterFix keeps the most accurate fix; unknown accuracy never replaces a known one", () => {
  const a = { lat: 1, lon: 1, accuracyM: 40, fixedAtMs: 1 };
  const b = { lat: 2, lon: 2, accuracyM: 12, fixedAtMs: 2 };
  const c = { lat: 3, lon: 3, accuracyM: null, fixedAtMs: 3 };
  assert.equal(betterFix(null, a), a);
  assert.equal(betterFix(a, b), b);
  assert.equal(betterFix(b, a), b);
  assert.equal(betterFix(b, c), b);
  assert.equal(betterFix(c, a), a);
  const tie = { ...a, fixedAtMs: 9 };
  assert.equal(betterFix(a, tie), tie, "a tie takes the newer fix");
});

test("shouldFollowGpsFix: only an untouched, uncommitted gps pickup follows a better fix", () => {
  const ok = { origin: "gps" as PickupOrigin, pinTouched: false, committed: false };
  assert.equal(shouldFollowGpsFix(ok), true);
  assert.equal(shouldFollowGpsFix({ ...ok, origin: null }), true, "seed the first pickup");
  assert.equal(shouldFollowGpsFix({ ...ok, origin: "terminal" }), false);
  assert.equal(shouldFollowGpsFix({ ...ok, origin: "manual" }), false);
  assert.equal(shouldFollowGpsFix({ ...ok, pinTouched: true }), false);
  assert.equal(shouldFollowGpsFix({ ...ok, committed: true }), false);
  // A cleared pickup is re-seeded from the fix, as before Part 24, but once
  // the passenger has touched the pin it no longer chases later fixes.
  assert.equal(shouldFollowGpsFix({ origin: null, pinTouched: true, committed: false }), true);
  assert.equal(
    shouldFollowGpsFix({ origin: null, pinTouched: false, committed: true }),
    true,
    "a destination chosen before the first fix still gets a pickup",
  );
});
