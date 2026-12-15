import assert from "node:assert/strict";
import { test } from "node:test";
import { pickCandidate } from "./matching";
import { TripRouteBodySchema } from "../routes/trips";
import type { ServiceClass } from "./service-class";

const profile = (userId: string, serviceClass: ServiceClass, capacity = 4) => ({
  userId,
  capacity,
  serviceClass,
});

const BOTH: ServiceClass[] = ["ctrike", "etrike"];

test("a ctrike-only request skips a nearer etrike", () => {
  const order = pickCandidate(
    [
      { driverId: "e1", distanceKm: 0.5 },
      { driverId: "c1", distanceKm: 2 },
    ],
    [profile("e1", "etrike"), profile("c1", "ctrike")],
    1,
    ["ctrike"],
  );
  assert.deepEqual(order, ["c1"]);
});

test("an ejeep driver is never returned for trike classes", () => {
  const order = pickCandidate(
    [
      { driverId: "j1", distanceKm: 0.1 },
      { driverId: "e1", distanceKm: 1 },
    ],
    [profile("j1", "ejeep", 20), profile("e1", "etrike")],
    1,
    BOTH,
  );
  assert.deepEqual(order, ["e1"]);
});

test("a driver whose capacity is below the passenger count is excluded", () => {
  const order = pickCandidate(
    [{ driverId: "e1", distanceKm: 1 }],
    [profile("e1", "etrike", 4)],
    5,
    BOTH,
  );
  assert.deepEqual(order, []);
});

test("nearest-first order is kept", () => {
  const order = pickCandidate(
    [
      { driverId: "a", distanceKm: 0.3 },
      { driverId: "b", distanceKm: 0.9 },
      { driverId: "c", distanceKm: 2.4 },
    ],
    [profile("c", "ctrike"), profile("a", "etrike"), profile("b", "ctrike")],
    1,
    BOTH,
  );
  assert.deepEqual(order, ["a", "b", "c"]);
});

test("candidates without an eligible profile are skipped", () => {
  const order = pickCandidate(
    [
      { driverId: "ghost", distanceKm: 0.1 },
      { driverId: "a", distanceKm: 1 },
    ],
    [profile("a", "etrike")],
    1,
    BOTH,
  );
  assert.deepEqual(order, ["a"]);
});

test("an old client body without vehicleClass parses as any", () => {
  const parsed = TripRouteBodySchema.parse({
    pickupLat: 14.1,
    pickupLon: 121.3,
    dropoffLat: 14.2,
    dropoffLon: 121.4,
  });
  assert.equal(parsed.vehicleClass, "any");
  assert.equal(parsed.passengerCount, 1);
});

test("an unknown vehicleClass is rejected by the schema", () => {
  const result = TripRouteBodySchema.safeParse({
    pickupLat: 14.1,
    pickupLon: 121.3,
    dropoffLat: 14.2,
    dropoffLon: 121.4,
    vehicleClass: "ejeep",
  });
  assert.equal(result.success, false);
});
