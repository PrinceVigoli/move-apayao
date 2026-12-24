import assert from "node:assert/strict";
import { test } from "node:test";
import { FARE_ASK_OVER_PESOS, LEGACY_DEFAULT_FARE_POLICY, bookingEstimate, chargedKm, estimateFare, pesos } from "./fare";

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

test("the fare covers driver to pickup plus the trip (release 2, owner's rule)", () => {
  const fare = (pickupLegKm: number, distanceKm: number) =>
    estimateFare(chargedKm({ distanceKm, pickupLegKm }), 1, LEGACY_DEFAULT_FARE_POLICY);
  assert.equal(fare(1.5, 2.0), 68);
  assert.equal(fare(0.3, 0.3), 45);
  assert.equal(fare(3.0, 5.0), 104);
});

test("chargedKm: a missing pickup leg is 0, so trips from before release 2 keep their fare", () => {
  assert.equal(chargedKm({ distanceKm: 3.27, pickupLegKm: null }), 3.27);
  assert.equal(chargedKm({ distanceKm: null, pickupLegKm: 1.2 }), 1.2);
  assert.equal(chargedKm({ distanceKm: null, pickupLegKm: null }), 0);
});

test("the passenger is asked only above 10 pesos more", () => {
  assert.equal(FARE_ASK_OVER_PESOS, 10);
});

test("bookingEstimate: the leg always belongs to the fare that is kept", () => {
  const server = { fareAmount: 68, pickupLegKm: 1.5, tripOnlyFareAmount: 56 };
  const kept = { fareAmount: 68, pickupLegKm: 1.5 };
  assert.deepEqual(bookingEstimate({}, server), kept);
  assert.deepEqual(bookingEstimate({ pickupLegKm: 0.4 }, server), kept, "a leg without its fare says nothing");
  assert.deepEqual(bookingEstimate({ fareAmount: 55.99, pickupLegKm: null }, server), kept);
  assert.deepEqual(bookingEstimate({ fareAmount: 56, pickupLegKm: null }, server), { fareAmount: 56, pickupLegKm: null });
  assert.deepEqual(bookingEstimate({ fareAmount: 60, pickupLegKm: 0.5 }, server), { fareAmount: 60, pickupLegKm: 0.5 });
  assert.deepEqual(bookingEstimate({ fareAmount: 60, pickupLegKm: 0 }, server), { fareAmount: 60, pickupLegKm: 0 });
  assert.deepEqual(bookingEstimate({ fareAmount: 60 }, server), { fareAmount: 60, pickupLegKm: 1.5 });
});

test("pesos: no decimals when whole, else two", () => {
  assert.equal(pesos(67), "₱67");
  assert.equal(pesos(67.5), "₱67.50");
  assert.equal(pesos(0), "₱0");
});
