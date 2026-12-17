import assert from "node:assert/strict";
import { test } from "node:test";
import { LEGACY_DEFAULT_FARE_POLICY, estimateFare } from "./fare";

test("LEGACY_DEFAULT_FARE_POLICY is pinned to 40/8/40/10 and frozen", () => {
  // Null-policy trips were priced with these values. Changing them would
  // silently re-attribute every historical breakdown: stamp the old values
  // onto those trips with a migration first.
  assert.deepEqual({ ...LEGACY_DEFAULT_FARE_POLICY }, { baseFare: 40, perKmFare: 8, minimumFare: 40, extraPassengerFare: 10 });
  assert.equal(Object.isFrozen(LEGACY_DEFAULT_FARE_POLICY), true);
});

test("DEFAULT_FARE_POLICY still matches the legacy snapshot (if it changes, the snapshot must not)", async () => {
  const { DEFAULT_FARE_POLICY } = await import("../routes/fare-policy");
  const { baseFare, perKmFare, minimumFare, extraPassengerFare } = DEFAULT_FARE_POLICY;
  assert.deepEqual(
    { baseFare, perKmFare, minimumFare, extraPassengerFare },
    { ...LEGACY_DEFAULT_FARE_POLICY },
    "DEFAULT_FARE_POLICY changed: keep LEGACY_DEFAULT_FARE_POLICY as is and stamp fare_policy_id on old trips",
  );
});

const policy = { baseFare: 40, perKmFare: 8, minimumFare: 40, extraPassengerFare: 10 };

test("estimateFare: base + km x perKm + extra seats, rounded to whole pesos", () => {
  // 40 + 3.27*8 = 66.16 -> 66; two extra seats add 20.
  assert.equal(estimateFare(3.27, 1, policy), 66);
  assert.equal(estimateFare(3.27, 3, policy), 86);
});

test("estimateFare: never below the minimum fare", () => {
  assert.equal(estimateFare(0.1, 1, { ...policy, minimumFare: 50 }), 50);
});
