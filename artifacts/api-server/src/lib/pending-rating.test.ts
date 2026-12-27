import assert from "node:assert/strict";
import test from "node:test";
import { pickPendingRating, PENDING_RATING_WINDOW_DAYS, type PendingReservationCandidate, type PendingTripCandidate } from "./pending-rating";

const now = new Date("2026-12-15T12:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

const trip = (id: number, completedAt: Date | null, overrides: Partial<PendingTripCandidate> = {}): PendingTripCandidate => ({
  id,
  completedAt,
  title: `Trip ${id}`,
  driverId: "driver-1",
  driverName: "Driver One",
  vehiclePlate: "ABC 123",
  fareAmount: 68,
  rated: false,
  ...overrides,
});
const reservation = (id: number, completedAt: Date | null, overrides: Partial<PendingReservationCandidate> = {}): PendingReservationCandidate => ({
  id,
  completedAt,
  title: `Reservation ${id}`,
  driverName: "Driver Two",
  vehiclePlate: "E-JEEP 1",
  rated: false,
  ...overrides,
});

test("window is 7 days", () => {
  assert.equal(PENDING_RATING_WINDOW_DAYS, 7);
});

test("returns null when there is nothing to rate", () => {
  assert.equal(pickPendingRating([], [], now), null);
});

test("excludes items completed more than 7 days ago", () => {
  assert.equal(pickPendingRating([trip(1, daysAgo(7.01))], [reservation(1, daysAgo(8))], now), null);
});

test("includes items completed just inside the 7-day window", () => {
  const item = pickPendingRating([trip(1, daysAgo(6.99))], [], now);
  assert.equal(item?.id, 1);
});

test("a c-trike trip carries its fare; a trip without one and an e-jeep reservation carry null", () => {
  assert.equal(pickPendingRating([trip(1, daysAgo(1))], [], now)?.fareAmount, 68);
  assert.equal(pickPendingRating([trip(1, daysAgo(1), { fareAmount: null })], [], now)?.fareAmount, null);
  assert.equal(pickPendingRating([], [reservation(2, daysAgo(1))], now)?.fareAmount, null);
});

test("excludes rated items", () => {
  assert.equal(pickPendingRating([trip(1, daysAgo(1), { rated: true })], [reservation(2, daysAgo(1), { rated: true })], now), null);
});

test("excludes a trip without a driver", () => {
  assert.equal(pickPendingRating([trip(1, daysAgo(1), { driverId: null, driverName: null })], [], now), null);
});

test("excludes items without a completion time", () => {
  assert.equal(pickPendingRating([trip(1, null)], [reservation(2, null)], now), null);
});

test("keeps a reservation whose run has no driver", () => {
  const item = pickPendingRating([], [reservation(5, daysAgo(1), { driverName: null })], now);
  assert.equal(item?.kind, "reservation");
  assert.equal(item?.driverName, null);
});

test("picks the oldest item across both kinds", () => {
  const item = pickPendingRating(
    [trip(1, daysAgo(2)), trip(2, daysAgo(1))],
    [reservation(9, daysAgo(3)), reservation(10, daysAgo(0.5))],
    now,
  );
  assert.deepEqual(item, {
    kind: "reservation",
    id: 9,
    completedAt: daysAgo(3).toISOString(),
    title: "Reservation 9",
    driverName: "Driver Two",
    vehiclePlate: "E-JEEP 1",
    fareAmount: null,
  });
});

test("returns the trip shape when a trip is oldest", () => {
  const item = pickPendingRating([trip(1, daysAgo(4))], [reservation(2, daysAgo(2))], now);
  assert.deepEqual(item, {
    kind: "trip",
    id: 1,
    completedAt: daysAgo(4).toISOString(),
    title: "Trip 1",
    driverName: "Driver One",
    vehiclePlate: "ABC 123",
    fareAmount: 68,
  });
});

test("ties on time prefer the trip, then the lower id", () => {
  const at = daysAgo(1);
  assert.equal(pickPendingRating([trip(7, at)], [reservation(1, at)], now)?.kind, "trip");
  assert.equal(pickPendingRating([trip(7, at), trip(3, at)], [], now)?.id, 3);
});
