import assert from "node:assert/strict";
import { test } from "node:test";
import { sosPeople } from "./sos-people";

type Ride = Parameters<typeof sosPeople>[0];
const NOTHING: Ride = { trip: null, walkUp: null, run: null };
const STARTED = new Date("2026-12-28T10:00:00Z");
const trip = (status: string, more: Partial<NonNullable<Ride["trip"]>> = {}): Ride => ({
  ...NOTHING,
  trip: { status, passengerCount: 3, startedAt: null, sameDriver: true, ...more },
});

test("a ride from the app: waiting, on board, over", () => {
  assert.deepEqual(sosPeople(trip("accepted")), { count: 3, state: "not_picked_up" });
  assert.deepEqual(sosPeople(trip("arrived")), { count: 3, state: "not_picked_up" });
  assert.deepEqual(sosPeople(trip("in_progress", { startedAt: STARTED })), { count: 3, state: "on_board" });
  assert.deepEqual(sosPeople(trip("completed", { startedAt: STARTED })), { count: 3, state: "ended" });
  assert.deepEqual(sosPeople(trip("cancelled", { startedAt: STARTED })), { count: 3, state: "ended" });
});

test("nobody was ever on board of a ride that was cancelled before the start, or only offered", () => {
  for (const status of ["cancelled", "matched", "requested", "no_driver"]) assert.equal(sosPeople(trip(status)), null, status);
});

test("a ride the driver gave back says nothing about this vehicle", () => {
  for (const status of ["accepted", "arrived", "in_progress", "completed", "cancelled"]) {
    assert.equal(sosPeople(trip(status, { startedAt: STARTED, sameDriver: false })), null, status);
  }
});

test("a ride from the road", () => {
  const walkUp = (status: string): Ride => ({ ...NOTHING, walkUp: { status, passengerCount: 2 } });
  assert.deepEqual(sosPeople(walkUp("in_progress")), { count: 2, state: "on_board" });
  assert.deepEqual(sosPeople(walkUp("completed")), { count: 2, state: "ended" });
  assert.deepEqual(sosPeople(walkUp("cancelled")), { count: 2, state: "ended" });
});

test("the e-jeep: as many as the driver has marked, also nobody, and the count stays when the trip is over", () => {
  const run = (status: string, boarded: number): Ride => ({ ...NOTHING, run: { status, boarded } });
  assert.deepEqual(sosPeople(run("on_route", 7)), { count: 7, state: "on_board" });
  assert.deepEqual(sosPeople(run("boarding", 0)), { count: 0, state: "on_board" });
  for (const status of ["completed", "cancelled"]) assert.deepEqual(sosPeople(run(status, 7)), { count: 7, state: "ended" }, status);
  // Cancelled while people were getting on, and brought back: they get on again.
  assert.equal(sosPeople(run("scheduled", 7)), null);
});

test("the ride from the app counts first, then the one from the road, then the e-jeep; without any it is not known", () => {
  const walkUp = { status: "in_progress", passengerCount: 2 };
  const run = { status: "on_route", boarded: 7 };
  assert.equal(sosPeople({ ...trip("in_progress", { startedAt: STARTED }), walkUp, run })!.count, 3);
  assert.equal(sosPeople({ trip: null, walkUp, run })!.count, 2);
  assert.equal(sosPeople(NOTHING), null);
});
