import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateFare } from "./fare";

const policy = { baseFare: 40, perKmFare: 8, minimumFare: 40, extraPassengerFare: 10 };

test("estimateFare: base + km x perKm + extra seats, rounded to whole pesos", () => {
  // 40 + 3.27*8 = 66.16 -> 66; two extra seats add 20.
  assert.equal(estimateFare(3.27, 1, policy), 66);
  assert.equal(estimateFare(3.27, 3, policy), 86);
});

test("estimateFare: never below the minimum fare", () => {
  assert.equal(estimateFare(0.1, 1, { ...policy, minimumFare: 50 }), 50);
});
