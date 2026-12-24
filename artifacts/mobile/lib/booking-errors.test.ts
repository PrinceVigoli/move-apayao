import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRICING_UNAVAILABLE_MESSAGE,
  activeTripIdOf,
  bookErrorMessage,
  bookingErrorCode,
  farePreviewErrorMessage,
  fareMayWorkLater,
  minTripMetres,
  tooCloseMessage,
} from "./booking-errors";
import { OFFLINE_ACTION_MESSAGE, setDeviceOffline } from "./offline-errors";

/** The generated client's ApiError shape: `status` plus the JSON body in `data`. */
function apiError(status: number, data: unknown) {
  return Object.assign(new Error(`HTTP ${status}`), { status, data });
}

const tooShort = apiError(400, {
  error: "Pickup and destination must be at least 0.2 km apart.",
  code: "TRIP_TOO_SHORT",
});

test("TRIP_TOO_SHORT says how far the drop-off must be", () => {
  assert.equal(
    farePreviewErrorMessage(tooShort),
    "That's too close. Pick a drop-off at least 200 m away.",
  );
  assert.equal(bookErrorMessage(tooShort), "That's too close. Pick a drop-off at least 200 m away.");
});

test("the minimum follows the server's configured distance", () => {
  const half = apiError(400, { error: "... at least 0.5 km apart.", code: "TRIP_TOO_SHORT" });
  assert.equal(minTripMetres(half), 500);
  const long = apiError(400, { error: "... at least 1.5 km apart.", code: "TRIP_TOO_SHORT" });
  assert.equal(tooCloseMessage(long), "That's too close. Pick a drop-off at least 1.5 km away.");
  // No number in the message: the server default (0.2 km).
  assert.equal(minTripMetres(apiError(400, { code: "TRIP_TOO_SHORT" })), 200);
});

test("outside the service area names the point to move", () => {
  const dropoff = apiError(400, {
    error: "Destination must be inside the Pudtol–Luna pilot area.",
    code: "OUTSIDE_PILOT_SERVICE_AREA",
    field: "dropoff",
  });
  const pickup = apiError(400, { code: "OUTSIDE_PILOT_SERVICE_AREA", field: "pickup" });
  assert.equal(
    farePreviewErrorMessage(dropoff),
    "That drop-off is outside the service area. Pick a closer place.",
  );
  assert.equal(
    farePreviewErrorMessage(pickup),
    "Your pickup is outside the service area. Move the pickup pin.",
  );
  assert.equal(bookErrorMessage(pickup), farePreviewErrorMessage(pickup));
});

test("pricing down (503) asks to try again", () => {
  const down = apiError(503, {
    error: "Road-distance pricing is temporarily unavailable. Please try again shortly.",
  });
  assert.equal(farePreviewErrorMessage(down), PRICING_UNAVAILABLE_MESSAGE);
  assert.match(bookErrorMessage(down), /no ride was booked/);
});

test("offline wins over any server answer", () => {
  setDeviceOffline(true);
  try {
    assert.equal(farePreviewErrorMessage(tooShort), OFFLINE_ACTION_MESSAGE);
    assert.equal(bookErrorMessage(tooShort), OFFLINE_ACTION_MESSAGE);
  } finally {
    setDeviceOffline(false);
  }
  const network = new TypeError("Network request failed");
  assert.equal(farePreviewErrorMessage(network), OFFLINE_ACTION_MESSAGE);
});

test("trying again helps after a lost signal or a server fault, not for a wrong place", () => {
  for (const error of [new TypeError("Network request failed"), apiError(503, {}), apiError(500, null), new Error("boom")]) {
    assert.equal(fareMayWorkLater(error), true);
  }
  for (const code of ["TRIP_TOO_SHORT", "OUTSIDE_PILOT_SERVICE_AREA"]) {
    assert.equal(fareMayWorkLater(apiError(400, { code })), false, code);
  }
  setDeviceOffline(true);
  try {
    assert.equal(fareMayWorkLater(tooShort), true, "the message is then about the signal");
  } finally {
    setDeviceOffline(false);
  }
});

test("an unknown fare failure keeps 'Route unavailable' (null)", () => {
  assert.equal(farePreviewErrorMessage(apiError(400, { error: "Invalid body" })), null);
  assert.equal(farePreviewErrorMessage(new Error("boom")), null);
  assert.equal(farePreviewErrorMessage(null), null);
});

test("the active trip is read from the ApiError body", () => {
  const active = apiError(409, { error: "You already have an active booking", activeTripId: 42 });
  assert.equal(activeTripIdOf(active), 42);
  // The older axios-style shape still works.
  assert.equal(activeTripIdOf({ response: { data: { activeTripId: 7 } } }), 7);
  assert.equal(activeTripIdOf(apiError(409, { activeTripId: null })), null);
  assert.equal(bookErrorMessage(active), "You already have a ride in progress.");
});

test("other Book failures use the server's text, else the fallback", () => {
  const hopOn = apiError(409, {
    code: "ETRIKE_HOP_ON",
    error: "E-trikes now run on fixed routes. Update the MOVE Apayao app to see them.",
  });
  assert.equal(bookingErrorCode(hopOn), "ETRIKE_HOP_ON");
  assert.equal(bookErrorMessage(hopOn), "E-trikes now run on fixed routes. Update the MOVE Apayao app to see them.");
  assert.equal(bookErrorMessage(new Error("HTTP 500")), "Unable to book a ride right now.");
});

test("too many fare checks: the passenger is told to wait, not that there is no route", () => {
  const limited = apiError(429, { error: "Too many fare estimates.", code: "FARE_RATE_LIMITED" });
  assert.equal(farePreviewErrorMessage(limited), "Too many tries. Wait a minute, then try again.");
  assert.equal(fareMayWorkLater(limited), true);
});
