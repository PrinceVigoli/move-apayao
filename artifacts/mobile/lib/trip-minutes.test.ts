import test from "node:test";
import assert from "node:assert/strict";
import { pickupEtaSeconds } from "./ctrike-view";
import { minutesForKm, minutesText } from "./trip-minutes";

test("minutesForKm: 20 km/h, whole minutes, never less than one", () => {
  assert.deepEqual([0, 0.1, 1, 3.8, 5.6, 25].map(minutesForKm), [1, 1, 3, 11, 17, 75]);
});

test("minutesText: hours only when there are any", () => {
  assert.deepEqual([1, 59, 60, 65, 125].map(minutesText), ["1 min", "59 min", "1 h", "1 h 5 min", "2 h 5 min"]);
});

test("the way to the pickup is counted at the same speed", () => {
  const km = (0.01 * 111.195) * 1.3;
  const seconds = pickupEtaSeconds({ lat: 18, lon: 121 }, { lat: 18.01, lon: 121 });
  assert.equal(minutesForKm(km), Math.round(seconds / 60));
});
