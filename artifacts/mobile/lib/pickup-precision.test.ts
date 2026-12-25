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
  createLookups,
  isOldFix,
  needsPinConfirm,
  nextPickupPlace,
  pickupIsOld,
  pickupAccuracyForRequest,
  pickupSourceFor,
  pickupTakenAgain,
  shouldFollowGpsFix,
  type PickupOrigin,
  type PickupPlace,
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

test("pickupSourceFor: gps is gps, the terminal default is terminal, a manual pick is pin_adjusted", () => {
  assert.equal(pickupSourceFor("gps"), "gps");
  // The terminal default is reported as its own value so reports can tell it
  // apart from a plain device fix.
  assert.equal(pickupSourceFor("terminal"), "terminal");
  assert.equal(pickupSourceFor("manual"), "pin_adjusted");
  assert.equal(pickupSourceFor(null), null);
  assert.equal(pickupSourceFor("cleared"), null);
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
  assert.equal(needsPinConfirm({ origin: "cleared", accuracyM: 140, confirmed: false }), false);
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
  // A pickup that was never set is seeded from the fix, even late.
  assert.equal(shouldFollowGpsFix({ origin: null, pinTouched: true, committed: false }), true);
  assert.equal(
    shouldFollowGpsFix({ origin: null, pinTouched: false, committed: true }),
    true,
    "a destination chosen before the first fix still gets a pickup",
  );
});

test("shouldFollowGpsFix: a pickup the passenger cleared stays empty", () => {
  for (const pinTouched of [true, false]) {
    for (const committed of [true, false]) {
      assert.equal(shouldFollowGpsFix({ origin: "cleared", pinTouched, committed }), false);
    }
  }
});

test("isOldFix: 'Use my current location' takes a position of the last 30 s only", () => {
  assert.equal(isOldFix(100_000, 130_000), false);
  assert.equal(isOldFix(100_000, 130_001), true);
  assert.equal(isOldFix(null, 130_000), true, "no position yet");
});

test("pickupIsOld: back on the screen, a position of before is taken again; a pin the passenger placed stays", () => {
  const now = 10_000_000;
  const back = { origin: "gps" as PickupOrigin, confirmed: false, fixAtMs: now - 30_001, awayMs: 1_000, nowMs: now };
  assert.equal(pickupIsOld(back), true);
  assert.equal(pickupIsOld({ ...back, fixAtMs: now - 30_000 }), false, "still of now");
  assert.equal(pickupIsOld({ ...back, origin: "terminal" }), true);
  // After a booking the pickup is empty.
  assert.equal(pickupIsOld({ ...back, origin: null, fixAtMs: null }), true);
  // Placed by hand, from "Book again", being typed, or emptied on purpose.
  for (const origin of ["manual", "cleared"] as const) {
    assert.equal(pickupIsOld({ ...back, origin, awayMs: 3_600_000 }), false, origin);
  }
  // "Pickup spot is correct", and back within a minute.
  assert.equal(pickupIsOld({ ...back, confirmed: true, awayMs: 60_000 }), false);
  assert.equal(pickupIsOld({ ...back, confirmed: true, awayMs: 60_001 }), true);
});

test("nextPickupPlace: back more than 100 m away the pickup is at another place; a better position is the same one", () => {
  const home = { latitude: 18.02, longitude: 121.18 };
  const north = (m: number) => ({ ...home, latitude: home.latitude + m / 111_195 });
  const staying = { no: 0, before: null };
  const back = { no: 0, before: { ...home, accuracyM: 0 } };
  assert.equal(nextPickupPlace(staying, north(400), 0), staying, "not away: only a better position, however far");
  assert.equal(nextPickupPlace(back, home, 0), back);
  assert.equal(nextPickupPlace(back, north(99), 0), back);
  assert.deepEqual(nextPickupPlace(back, north(101), 0), { no: 1, before: null });
  // The first position there may be a rough one, near the old place.
  const after = (...pickups: (typeof home | null)[]) =>
    pickups.reduce((place: PickupPlace, pickup) => nextPickupPlace(place, pickup, 0), back);
  assert.deepEqual(after(north(60), north(300)), { no: 1, before: null });
  // Counted once: after that it only gets more exact again.
  assert.deepEqual(after(north(300), north(550)), { no: 1, before: null });
  // Emptied meanwhile: the next pickup is a first one anyway.
  assert.deepEqual(after(null, north(300)), { no: 0, before: null });
});

test("nextPickupPlace: a rough position counts at once when it is surely somewhere else, and never when it is not", () => {
  const home = { latitude: 18.02, longitude: 121.18 };
  const north = (m: number) => ({ ...home, latitude: home.latitude + m / 111_195 });
  const back = { no: 0, before: { ...home, accuracyM: 15 } };
  // 348 m off with an accuracy of 600 m can be the same place, also when no better one comes (in a house).
  assert.equal(nextPickupPlace(back, north(348), 600), back);
  assert.equal(nextPickupPlace(back, north(5), 15), back, "a better one: the same place");
  assert.deepEqual(nextPickupPlace(back, north(300), 15), { no: 1, before: null }, "a better one: somewhere else after all");
  // One position in five is farther off than the phone says, hardly any more than twice as far.
  assert.equal(nextPickupPlace(back, north(1_299), 600), back);
  // Kilometres away there is nothing to wait for: later the map would be taken from what the person looks at by then.
  assert.deepEqual(nextPickupPlace(back, north(3_000), 600), { no: 1, before: null });
  assert.deepEqual(nextPickupPlace(back, null, 600), { no: 0, before: null });
  // The one from before was the rough one: a good one next to it is the same place.
  const rough = { no: 0, before: { ...home, accuracyM: 600 } };
  assert.equal(nextPickupPlace(rough, north(348), 15), rough);
  assert.deepEqual(nextPickupPlace(rough, north(3_000), 15), { no: 1, before: null });
});

test("nextPickupPlace: until there is a new position nothing is known, also when they come back twice", () => {
  const home = { latitude: 18.02, longitude: 121.18 };
  const north = (m: number) => ({ ...home, latitude: home.latitude + m / 111_195 });
  const back = { no: 0, before: { ...home, accuracyM: 15 } };
  // The pickup is still the rough one from the first return.
  assert.equal(nextPickupPlace(back, north(348), null), back);
  assert.deepEqual(nextPickupPlace(back, north(348), 15), { no: 1, before: null });
  assert.deepEqual(nextPickupPlace(back, null, null), { no: 0, before: null });
});

test("pickupTakenAgain: back twice, the first place still counts, unless it was a rough one that is known better by now", () => {
  const home = { latitude: 18.02, longitude: 121.18 };
  const north = (m: number) => ({ ...home, latitude: home.latitude + m / 111_195 });
  const at = (m: number, accuracyM: number | null, confirmed = false) => ({ pickup: north(m), accuracyM, confirmed });
  const left = (m: number, accuracyM: number) => ({ no: 0, before: { ...north(m), accuracyM } });

  // The first time: the last pickup, with its accuracy.
  assert.deepEqual(pickupTakenAgain({ no: 3, before: null }, at(20, 600)), { no: 3, before: { ...north(20), accuracyM: 600 } });
  assert.deepEqual(pickupTakenAgain({ no: 3, before: null }, { ...at(0, null), pickup: null }), { no: 3, before: null });
  // Back twice before it moved far: the first place is the one that the map showed.
  const exact = left(0, 15);
  assert.equal(pickupTakenAgain(exact, at(90, 10)), exact);
  assert.equal(pickupTakenAgain(exact, at(348, 600)), exact);
  // Nothing new since the last time, or only something worse.
  const rough = left(350, 600);
  assert.equal(pickupTakenAgain(rough, at(350, null)), rough);
  assert.equal(pickupTakenAgain(rough, at(800, 2_000)), rough);

  // The first one was rough, and an exact one came at the same place: now a kilometre away is another place.
  const known = pickupTakenAgain(rough, at(0, 12));
  assert.deepEqual(known, left(0, 12));
  assert.equal(nextPickupPlace(rough, north(1_000), 12), rough);
  assert.deepEqual(nextPickupPlace(known, north(1_000), 12), { no: 1, before: null });
  assert.equal(nextPickupPlace(known, north(60), 12), known);
  // Less rough is better too, but only clearly less rough: measured from a place that is hardly better,
  // a pickup far from the one the map showed would count as the same place.
  assert.deepEqual(pickupTakenAgain(rough, at(100, 120)), left(100, 120));
  const first = left(0, 600);
  assert.equal(pickupTakenAgain(first, at(900, 500)), first);
  assert.deepEqual(nextPickupPlace(first, north(1_700), 12), { no: 1, before: null });
  assert.equal(nextPickupPlace(left(900, 500), north(1_700), 12).no, 0);
  assert.equal(pickupTakenAgain(first, at(900, 300)), first);
  assert.deepEqual(pickupTakenAgain(first, at(900, 290)), left(900, 290));
});

test("pickupTakenAgain: a pin the passenger said is right counts as exact", () => {
  const home = { latitude: 18.02, longitude: 121.18 };
  const north = (m: number) => ({ ...home, latitude: home.latitude + m / 111_195 });
  const right = { pickup: home, accuracyM: 600, confirmed: true };
  const place = pickupTakenAgain({ no: 0, before: null }, right);
  assert.deepEqual(place, { no: 0, before: { ...home, accuracyM: 0 } });
  assert.deepEqual(nextPickupPlace(place, north(850), 12), { no: 1, before: null });
  assert.equal(nextPickupPlace(place, north(60), 12), place);
  assert.deepEqual(pickupTakenAgain({ no: 0, before: { ...north(350), accuracyM: 600 } }, right), place);
});

test("createLookups: only the last lookup of a field counts", () => {
  const lookups = createLookups();
  const first = lookups.start("pickup");
  assert.equal(first(), true);
  const other = lookups.start("dropoff");
  const second = lookups.start("pickup");
  assert.equal(first(), false, "typed again, or picked another place");
  assert.equal(second(), true);
  assert.equal(other(), true, "the other field is not disturbed");
});
