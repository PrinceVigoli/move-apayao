import assert from "node:assert/strict";
import test from "node:test";
import type { Trip } from "@workspace/db";
import { REQUEST_TTL_MS } from "./dispatch";
import { fareQuestionOpen, offerHidden, passengerAssignment, tripView } from "./trip-view";
import { TRIP_STATUSES } from "./trip-status";

const NOW = new Date("2026-12-24T02:00:00.000Z");
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

/** A trip while an offer is out: ₱67 for this driver, ₱60 estimated. */
function trip(overrides: Partial<Trip> = {}): Trip {
  return {
    id: 7,
    passengerId: "passenger-1",
    driverId: "driver-1",
    vehicleId: "vehicle-1",
    pickupLat: 18.2,
    pickupLon: 121.1,
    pickupAddress: "Market",
    pickupAccuracyM: null,
    pickupSource: null,
    dropoffLat: 18.3,
    dropoffLon: 121.2,
    dropoffAddress: "Hall",
    passengerCount: 1,
    clientRequestId: "client-request-1",
    status: "matched",
    fareAmount: 67,
    farePolicyId: null,
    distanceKm: 2,
    routeDurationSeconds: 300,
    routePolyline: null,
    distanceSource: "google_routes",
    pickupLegKm: 1.4,
    pickupLegSource: "straight_line",
    estimatedFareAmount: 60,
    estimatedPickupLegKm: 0.9,
    fareConfirmSupported: true,
    fareConfirmStatus: null,
    fareConfirmExpiresAt: null,
    requestedClass: "any",
    vehicleClass: "ctrike",
    terminalId: null,
    travelledKm: null,
    travelledKmSource: null,
    travelledKmComputedAt: null,
    travelledPolyline: null,
    cancelReason: null,
    cancelReasonCode: null,
    cancelDetails: null,
    cancelledBy: null,
    cancelledByRole: null,
    cancelStage: null,
    pickupCode: "4821",
    matchedAt: at(-5),
    offerExpiresAt: at(25),
    acceptedAt: null,
    arrivedAt: null,
    startedAt: null,
    completedAt: null,
    driverNameSnapshot: null,
    plateSnapshot: null,
    cancelledAt: null,
    createdAt: at(-60),
    ...overrides,
  };
}

const HIDDEN = {
  driverId: null,
  vehicleId: null,
  vehicleClass: null,
  matchedAt: null,
  offerExpiresAt: null,
  pickupLegKm: null,
  pickupLegSource: null,
  pickupLegApproximate: false,
  fareAmount: 60,
};

function pick(view: object, keys: readonly string[]) {
  return Object.fromEntries(keys.map((key) => [key, (view as Record<string, unknown>)[key]]));
}

test("matched looks requested to the passenger", () => {
  const view = tripView(trip(), "passenger", NOW);
  assert.equal(view.status, "requested");
  assert.equal(view.offerPending, true);
  assert.deepEqual(pick(view, Object.keys(HIDDEN)), HIDDEN);
  // What the passenger booked is still there.
  assert.equal(view.distanceKm, 2);
  assert.equal(view.estimatedFareAmount, 60);
  assert.equal(view.estimatedPickupLegKm, 0.9);
});

test("a matched trip booked before the update keeps its own fare for the passenger", () => {
  const view = tripView(trip({ estimatedFareAmount: null, estimatedPickupLegKm: null, pickupLegKm: null, pickupLegSource: null }), "passenger", NOW);
  assert.equal(view.fareAmount, 67);
  assert.equal(view.estimatedFareAmount, null);
});

test("cancelled before accept hides the driver, and stays cancelled", () => {
  const cancelled = trip({ status: "cancelled", cancelledByRole: "passenger", cancelStage: "matched", cancelReasonCode: "changed_mind", cancelledAt: NOW });
  const view = tripView(cancelled, "passenger", NOW);
  assert.equal(view.status, "cancelled");
  assert.equal(view.offerPending, false);
  assert.deepEqual(pick(view, Object.keys(HIDDEN)), HIDDEN);
  assert.equal(tripView(cancelled, "driver", NOW).driverId, "driver-1");
  assert.equal(tripView(cancelled, "admin", NOW).driverId, "driver-1");
});

test("an old ride the asked driver cancelled before accepting does not give away the driver's id", () => {
  // Rides from before Part 23: a driver could cancel an offer, so cancelled_by holds their id.
  const old = trip({ status: "cancelled", cancelledBy: "driver-1", cancelledByRole: "driver", cancelStage: "matched", cancelledAt: NOW });
  const view = tripView(old, "passenger", NOW);
  assert.equal(view.cancelledBy, null);
  assert.equal(view.cancelledByRole, "driver");
  assert.ok(!JSON.stringify(view).includes("driver-1"));
  assert.equal(tripView(old, "admin", NOW).cancelledBy, "driver-1");
  // The passenger's own cancel, and one after accept, stay as they are.
  assert.equal(tripView({ ...old, cancelledBy: "passenger-1", cancelledByRole: "passenger" }, "passenger", NOW).cancelledBy, "passenger-1");
  assert.equal(tripView({ ...old, acceptedAt: at(-20) }, "passenger", NOW).cancelledBy, "driver-1");
});

test("cancelled after accept shows the passenger what they saw before", () => {
  const view = tripView(trip({ status: "cancelled", acceptedAt: at(-20), cancelledByRole: "driver", cancelledAt: NOW }), "passenger", NOW);
  assert.equal(view.driverId, "driver-1");
  assert.equal(view.fareAmount, 67);
  assert.equal(view.pickupLegKm, 1.4);
});

test("accepted and later show the passenger everything", () => {
  for (const status of ["accepted", "arrived", "in_progress", "completed"]) {
    const view = tripView(trip({ status, acceptedAt: at(-20), offerExpiresAt: null }), "passenger", NOW);
    assert.deepEqual(
      pick(view, ["status", "driverId", "vehicleId", "vehicleClass", "fareAmount", "pickupLegKm", "pickupLegSource", "pickupLegApproximate", "offerPending"]),
      { status, driverId: "driver-1", vehicleId: "vehicle-1", vehicleClass: "ctrike", fareAmount: 67, pickupLegKm: 1.4, pickupLegSource: "straight_line", pickupLegApproximate: true, offerPending: false },
      status,
    );
  }
});

test("the offered driver and an admin see the offer", () => {
  for (const viewer of ["driver", "admin"] as const) {
    const view = tripView(trip({ pickupLegSource: "osrm" }), viewer, NOW);
    assert.deepEqual(
      pick(view, ["status", "driverId", "vehicleId", "fareAmount", "pickupLegKm", "pickupLegApproximate"]),
      { status: "matched", driverId: "driver-1", vehicleId: "vehicle-1", fareAmount: 67, pickupLegKm: 1.4, pickupLegApproximate: false },
      viewer,
    );
    assert.equal(view.offerExpiresAt?.getTime(), at(25).getTime(), viewer);
  }
});

test("only the offered driver is told how many seconds the offer has left, by the server's clock", () => {
  // A 30 s offer made 15 s ago, whatever the phone's own clock says.
  const offer = trip({ matchedAt: at(-15), offerExpiresAt: at(15) });
  assert.equal(tripView(offer, "driver", NOW).offerSecondsLeft, 15);
  assert.equal(tripView(offer, "passenger", NOW).offerSecondsLeft, null);
  assert.equal(tripView(offer, "admin", NOW).offerSecondsLeft, null);
  assert.equal(tripView({ ...offer, offerExpiresAt: at(14.2) }, "driver", NOW).offerSecondsLeft, 15, "whole seconds");
  assert.equal(tripView({ ...offer, offerExpiresAt: at(-3) }, "driver", NOW).offerSecondsLeft, 0, "over, but not swept yet");
  assert.equal(tripView({ ...offer, offerExpiresAt: null }, "driver", NOW).offerSecondsLeft, null);
  for (const status of TRIP_STATUSES.filter((s) => s !== "matched")) {
    assert.equal(tripView({ ...offer, status }, "driver", NOW).offerSecondsLeft, null, status);
  }
});

test("only the passenger is told how long the search has gone on, by the server's clock, also while a driver is asked", () => {
  const search = { searchElapsedSeconds: 60, searchLimitSeconds: REQUEST_TTL_MS / 1000 };
  const none = { searchElapsedSeconds: null, searchLimitSeconds: null };
  const fields = Object.keys(search);
  const searching = trip({ status: "requested", driverId: null, vehicleId: null, matchedAt: null, offerExpiresAt: null });
  for (const row of [searching, trip()]) {
    assert.deepEqual(pick(tripView(row, "passenger", NOW), fields), search, row.status);
    assert.deepEqual(pick(tripView(row, "driver", NOW), fields), none, row.status);
    assert.deepEqual(pick(tripView(row, "admin", NOW), fields), none, row.status);
  }
  const elapsed = (seconds: number) => tripView({ ...searching, createdAt: at(-seconds) }, "passenger", NOW).searchElapsedSeconds;
  assert.equal(elapsed(119.9), 119, "whole seconds that have passed");
  assert.equal(elapsed(-2), 0, "the database's clock may be a little ahead");
  assert.equal(elapsed(320), 320, "a last driver may still be asked after the limit");
  for (const status of TRIP_STATUSES.filter((s) => s !== "requested" && s !== "matched")) {
    for (const acceptedAt of [null, at(-20)]) {
      assert.deepEqual(pick(tripView(trip({ status, acceptedAt }), "passenger", NOW), fields), none, status);
    }
  }
});

test("pickupCode is always null and the raw question columns are never sent", () => {
  for (const status of TRIP_STATUSES) {
    for (const viewer of ["passenger", "driver", "admin"] as const) {
      const view = tripView(trip({ status, acceptedAt: at(-20) }), viewer, NOW);
      assert.equal(view.pickupCode, null, `${status} ${viewer}`);
      for (const raw of ["fareConfirmSupported", "fareConfirmStatus", "fareConfirmExpiresAt"]) {
        assert.ok(!(raw in view), `${raw} in ${status} ${viewer}`);
      }
      assert.ok(!JSON.stringify(view).includes("4821"));
    }
  }
});

test("fareConfirm: null when never asked, then pending with a countdown, then kept once the time is over", () => {
  const asked = (seconds: number, overrides: Partial<Trip> = {}) =>
    trip({ status: "accepted", acceptedAt: at(-5), fareAmount: 82, estimatedFareAmount: 68, fareConfirmStatus: "pending", fareConfirmExpiresAt: at(seconds), ...overrides });
  assert.equal(tripView(trip({ status: "accepted", acceptedAt: at(-5) }), "passenger", NOW).fareConfirm, null);
  for (const viewer of ["passenger", "driver", "admin"] as const) {
    assert.deepEqual(tripView(asked(24.2), viewer, NOW).fareConfirm, {
      status: "pending", estimateFareAmount: 68, newFareAmount: 82, expiresAt: at(24.2).toISOString(), secondsLeft: 25,
    }, viewer);
  }
  assert.deepEqual(tripView(asked(0), "passenger", NOW).fareConfirm, {
    status: "kept", estimateFareAmount: 68, newFareAmount: 82, expiresAt: at(0).toISOString(), secondsLeft: 0,
  });
  assert.equal(tripView(asked(20, { status: "arrived" }), "driver", NOW).fareConfirm?.status, "pending", "still open after Arrived");
  assert.equal(tripView(asked(20, { fareConfirmStatus: "kept" }), "driver", NOW).fareConfirm?.status, "kept");
  const declined = tripView(asked(20, { status: "cancelled", cancelledByRole: "passenger", fareConfirmStatus: "declined" }), "driver", NOW).fareConfirm;
  assert.equal(declined?.status, "declined");
  assert.equal(declined?.secondsLeft, 0);
});

test("the question ends with the trip: nobody is asked about a ride that is over", () => {
  for (const status of ["cancelled", "completed", "in_progress"]) {
    const row = trip({ status, acceptedAt: at(-5), fareConfirmStatus: "pending", fareConfirmExpiresAt: at(20) });
    assert.equal(fareQuestionOpen(row, NOW), false, status);
    assert.equal(tripView(row, "passenger", NOW).fareConfirm?.status, "kept", status);
  }
});

test("tripView keeps the cancel-reason rules and any extra list fields", () => {
  const row = { ...trip({ status: "cancelled", acceptedAt: at(-20), cancelledByRole: "passenger", cancelReasonCode: "driver_not_moving", cancelDetails: "he is asleep" }), extra: 5 };
  const forDriver = tripView(row, "driver", NOW);
  assert.equal(forDriver.cancelDetails, null);
  assert.equal(forDriver.cancelReasonLabel, "The passenger cancelled the trip");
  assert.equal(forDriver.extra, 5);
  assert.equal(tripView(row, "passenger", NOW).cancelDetails, "he is asleep");
});

test("what the passenger said about the ride goes to the office and to themselves, never to the driver", () => {
  const rating = { driverRating: 2, driverRatingComment: "Drove too fast", driverRatingTags: ["unsafe_driving"] };
  const row = { ...trip({ status: "completed", acceptedAt: at(-900) }), ...rating };
  const forDriver = tripView(row, "driver", NOW);
  for (const field of Object.keys(rating)) assert.equal(field in forDriver, false, field);
  assert.equal(row.driverRating, 2, "the row itself is left alone");
  for (const viewer of ["admin", "passenger"] as const) {
    const { driverRating, driverRatingComment, driverRatingTags } = tripView(row, viewer, NOW);
    assert.deepEqual({ driverRating, driverRatingComment, driverRatingTags }, rating);
  }
});

test("offerHidden: only while an offer is out, or for a ride that ended before anyone accepted", () => {
  assert.equal(offerHidden({ status: "matched", acceptedAt: null }), true);
  assert.equal(offerHidden({ status: "cancelled", acceptedAt: null }), true);
  assert.equal(offerHidden({ status: "cancelled", acceptedAt: NOW }), false);
  assert.equal(offerHidden({ status: "requested", acceptedAt: null }), false);
  assert.equal(offerHidden({ status: "accepted", acceptedAt: NOW }), false);
});

test("passengerAssignment: no driver or vehicle until one accepts", () => {
  assert.deepEqual(passengerAssignment(trip()), { status: "requested", driverId: null, vehicleId: null });
  assert.deepEqual(passengerAssignment(trip({ status: "cancelled" })), { status: "cancelled", driverId: null, vehicleId: null });
  assert.deepEqual(passengerAssignment(trip({ status: "accepted", acceptedAt: NOW })), { status: "accepted", driverId: "driver-1", vehicleId: "vehicle-1" });
});

test("passengerAssignment: a ride that is over gives nobody to follow, only its status", () => {
  for (const status of TRIP_STATUSES) {
    const during = ["accepted", "arrived", "in_progress"].includes(status);
    assert.deepEqual(
      passengerAssignment(trip({ status, acceptedAt: at(-600) })),
      { status: status === "matched" ? "requested" : status, driverId: during ? "driver-1" : null, vehicleId: during ? "vehicle-1" : null },
      status,
    );
  }
  // The answers about the finished ride still name the driver (receipt, history, rating).
  assert.equal(tripView(trip({ status: "completed", acceptedAt: at(-600) }), "passenger", NOW).driverId, "driver-1");
});
