import assert from "node:assert/strict";
import { test } from "node:test";
import { nearbyDriverView, type NearbyDriverRow } from "./nearby-driver";

/**
 * GET /drivers/nearby shows a c-trike driver to a passenger before any
 * booking: first name, photo, rating and plate only (Privacy Notice; owner
 * decision 2026-12-23). `fullName` stays for installed v6 apps, which label
 * the map pin with it, but carries the first name too.
 */
function row(overrides: Partial<NearbyDriverRow> = {}): NearbyDriverRow {
  return {
    userId: "00000000-0000-4000-8000-000000000001",
    vehicleType: "c-trike",
    serviceClass: "ctrike",
    vehicleColor: "red",
    plateNumber: "ABC 123",
    isAvailable: true,
    currentLat: 18.2,
    currentLon: 121.1,
    rating: 4.8,
    totalTrips: 0,
    fullName: "Juan Dela Cruz",
    avatarUrl: "https://example.test/juan.jpg",
    ...overrides,
  };
}

test("a full name becomes the first name, in both firstName and the old fullName key", () => {
  const view = nearbyDriverView(row(), 1.25);
  assert.equal(view.firstName, "Juan");
  assert.equal(view.fullName, "Juan");
  assert.equal(view.distanceKm, 1.25);
});

test("a single-word name keeps the word; extra whitespace is ignored", () => {
  assert.equal(nearbyDriverView(row({ fullName: "Cher" }), 0).firstName, "Cher");
  assert.equal(nearbyDriverView(row({ fullName: "  Maria\tClara  Santos " }), 0).firstName, "Maria");
});

test("a missing, empty or blank name is null in both keys", () => {
  for (const fullName of [null, "", "   "]) {
    const view = nearbyDriverView(row({ fullName }), 0);
    assert.equal(view.firstName, null, `firstName for ${JSON.stringify(fullName)}`);
    assert.equal(view.fullName, null, `fullName for ${JSON.stringify(fullName)}`);
  }
});

test("isNewDriver replaces the trip count, which is never sent", () => {
  const fresh = nearbyDriverView(row({ totalTrips: 0 }), 0);
  assert.equal(fresh.isNewDriver, true);
  assert.ok(!("totalTrips" in fresh));
  const seasoned = nearbyDriverView(row({ totalTrips: 12 }), 0);
  assert.equal(seasoned.isNewDriver, false);
  assert.ok(!("totalTrips" in seasoned));
});

test("the rest of the card (photo, rating, plate, position) is passed through", () => {
  const view = nearbyDriverView(row(), 2);
  assert.deepEqual(view, {
    userId: "00000000-0000-4000-8000-000000000001",
    vehicleType: "c-trike",
    serviceClass: "ctrike",
    vehicleColor: "red",
    plateNumber: "ABC 123",
    isAvailable: true,
    currentLat: 18.2,
    currentLon: 121.1,
    rating: 4.8,
    firstName: "Juan",
    fullName: "Juan",
    isNewDriver: true,
    avatarUrl: "https://example.test/juan.jpg",
    distanceKm: 2,
    fareEstimate: null,
  });
});

test("the fare for this driver is passed on when the passenger's trip is known", () => {
  const fareEstimate = { fareAmount: 68, pickupLegKm: 1.5, approximate: false };
  assert.deepEqual(nearbyDriverView(row(), 1, fareEstimate).fareEstimate, fareEstimate);
});
