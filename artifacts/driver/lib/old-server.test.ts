/** Release 2 apps on a server that is not updated yet: every driver row of contract 6.1 (D06). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  START_BUSY_MESSAGE,
  START_CODE_LOCKED_MESSAGE,
  chatPhotosAllowed,
  clearsTypedCode,
  checkInAlreadyDone,
  ejeepServerRules,
  fareWaiting,
  isMissingEndpoint,
  manifestLoad,
  offerLegs,
  roadsFromServiceMap,
  spotWaitsOf,
  startRefusal,
  waitingAt,
} from "./old-server";

const apiError = (status: number, data: unknown = null) => Object.assign(new Error("x"), { status, data });

// --- Start ------------------------------------------------------------------------

test("Start: an old server's 400 opens the code sheet", () => {
  const old400 = apiError(400, { error: "Enter the passenger's 4-digit pickup PIN" });
  assert.deepEqual(startRefusal(old400, false), { kind: "ask_code" });
});

test("Start: a wrong code says how many tries are left, in our own words", () => {
  const wrong = (attemptsRemaining?: number) =>
    startRefusal(
      apiError(400, { error: "Pickup PIN is incorrect", code: "PICKUP_PIN_INCORRECT", attemptsRemaining }),
      true,
    );
  assert.deepEqual(wrong(3), { kind: "wrong_code", message: "That code is not right. 3 tries left." });
  assert.deepEqual(wrong(1), { kind: "wrong_code", message: "That code is not right. 1 try left." });
  assert.deepEqual(wrong(), { kind: "wrong_code", message: "That code is not right. Ask the passenger again." });
});

test("Start: locked only with the server's own code; a plain 429 is just 'busy'", () => {
  const locked = apiError(429, { error: "Too many incorrect PIN attempts.", code: "PICKUP_PIN_LOCKED" });
  assert.deepEqual(startRefusal(locked, true), { kind: "locked", message: START_CODE_LOCKED_MESSAGE });
  for (const sentCode of [true, false]) {
    for (const data of [null, {}, { error: "Too many requests" }, { code: "SOMETHING_ELSE" }]) {
      assert.deepEqual(startRefusal(apiError(429, data), sentCode), { kind: "busy", message: START_BUSY_MESSAGE });
    }
  }
  assert.equal(START_BUSY_MESSAGE, "Try again in a minute.");
});

test("Start: a 400 without a code after a code was sent means the trip moved on: read it again", () => {
  assert.deepEqual(startRefusal(apiError(400, { error: "Pickup PIN is incorrect" }), true), { kind: "refetch" });
});

test("Start: a new server's 409 never opens the sheet, nor does any other failure", () => {
  for (const sentCode of [true, false]) {
    for (const code of ["FARE_CONFIRM_PENDING", "NOT_ARRIVED", "TRIP_CHANGED", undefined]) {
      assert.deepEqual(startRefusal(apiError(409, { error: "x", code }), sentCode), { kind: "not_old_server" });
    }
    for (const error of [apiError(403), apiError(404), apiError(500), new TypeError("Network request failed"), null]) {
      assert.deepEqual(startRefusal(error, sentCode), { kind: "not_old_server" });
    }
  }
});

test("Start: only a wrong code empties the box; no signal or 'busy' keeps what was typed", () => {
  const wrong = startRefusal(apiError(400, { code: "PICKUP_PIN_INCORRECT", attemptsRemaining: 2 }), true);
  assert.equal(clearsTypedCode(wrong), true);
  assert.equal(clearsTypedCode(startRefusal(apiError(429, { code: "PICKUP_PIN_LOCKED" }), true)), true);
  assert.equal(clearsTypedCode(startRefusal(apiError(429), true)), false);
  assert.equal(clearsTypedCode(startRefusal(new TypeError("Network request failed"), true)), false);
  assert.equal(clearsTypedCode(null), false);
  const sheet = readFileSync(new URL("../components/trip/PickupCodeSheet.tsx", import.meta.url), "utf8");
  assert.match(sheet, /if \(clearsTypedCode\(refusal\)\) setCode\(""\);/);
});

// --- Trip fields --------------------------------------------------------------------

test("offer: no pickup distance from an old server is unknown, the trip's distance is there", () => {
  assert.deepEqual(offerLegs({ distanceKm: 2 }), { pickupKm: null, approximate: false, tripKm: 2 });
  assert.deepEqual(offerLegs({ distanceKm: 2, pickupLegKm: 1.4, pickupLegApproximate: true }), {
    pickupKm: 1.4,
    approximate: true,
    tripKm: 2,
  });
  // The new server knows there is none (booked before the update).
  assert.deepEqual(offerLegs({ pickupLegKm: null, pickupLegApproximate: false }), {
    pickupKm: null,
    approximate: false,
    tripKm: null,
  });
});

test("fare question: no field means no wait", () => {
  assert.equal(fareWaiting({}), false);
  assert.equal(fareWaiting(undefined), false);
  assert.equal(fareWaiting({ fareConfirm: null }), false);
  const ask = { estimateFareAmount: 68, newFareAmount: 82, expiresAt: "2026-12-24T00:00:00Z", secondsLeft: 12 };
  assert.equal(fareWaiting({ fareConfirm: { ...ask, status: "pending" } }), true);
  assert.equal(fareWaiting({ fareConfirm: { ...ask, status: "kept" } }), false);
  assert.equal(fareWaiting({ fareConfirm: { ...ask, status: "declined" } }), false);
});

test("chat photos: only when the server says so", () => {
  assert.equal(chatPhotosAllowed(undefined), false);
  assert.equal(chatPhotosAllowed({}), false);
  assert.equal(chatPhotosAllowed({ photosAllowed: false }), false);
  assert.equal(chatPhotosAllowed({ photosAllowed: true }), true);
});

// --- Map lines ----------------------------------------------------------------------

test("map lines: a 404 means use the older map; other failures do not", () => {
  assert.equal(isMissingEndpoint(apiError(404)), true);
  for (const error of [apiError(500), apiError(403), new TypeError("Network request failed"), null]) {
    assert.equal(isMissingEndpoint(error), false);
  }
});

test("map lines: the older map gives e-trike lines and all stops, and no e-jeep road", () => {
  const stops = [{ name: "Market", lat: 18.1, lon: 121.4 }];
  const ejeepStops = [
    { name: "Pudtol Public Market", lat: null, lon: null },
    { name: "ASC", lat: 18.3, lon: 121.5 },
  ];
  assert.deepEqual(
    roadsFromServiceMap({
      ejeep: { name: "E-jeep", stops: ejeepStops },
      etrikeRoutes: [
        { id: 4, name: "Route 1", polyline: "_p~iF~ps|U_ulLnnqC", stops },
        { id: 5, name: "Route 2", polyline: null, stops },
      ],
    }),
    {
      ejeepStops,
      etrikeRoutes: [
        { id: 4, polyline: "_p~iF~ps|U_ulLnnqC", stops },
        { id: 5, polyline: null, stops },
      ],
    },
  );
  assert.deepEqual(roadsFromServiceMap({ ejeep: null, etrikeRoutes: [] }), { ejeepStops: [], etrikeRoutes: [] });
});

// --- E-jeep ---------------------------------------------------------------------------

const run = (currentStopIndex: number) => ({ currentStopIndex });
type Ticket = Parameters<typeof manifestLoad>[0]["reservations"][number];
const ticket = (over: Partial<Ticket>): Ticket => ({
  status: "confirmed",
  seats: [],
  standing: [],
  pickupIndex: 0,
  dropoffIndex: 4,
  ...over,
});

test("e-jeep: the new server's own count is used as it is", () => {
  const load = { onBoard: 9, seated: 7, standing: 2, booked: 1, capacity: 29, placesFree: 3, full: false, carried: 12 };
  assert.equal(manifestLoad({ run: run(1), reservations: [ticket({ status: "boarded", seats: [1] })], load }), load);
});

test("e-jeep: without it the phone counts from the passenger list", () => {
  const load = manifestLoad({
    run: run(1),
    reservations: [
      ticket({ status: "boarded", seats: [1, 2], standing: [1] }),
      ticket({ status: "completed", seats: [3], dropoffIndex: 1 }),
      // Not answered yet, from an earlier stop: still holds the place.
      ticket({ seats: [4] }),
      // Gets on later: holds nothing on this stretch.
      ticket({ seats: [5, 6], pickupIndex: 2 }),
      ticket({ status: "cancelled", seats: [7] }),
      ticket({ status: "no_show", seats: [8] }),
    ],
  });
  assert.deepEqual(load, {
    onBoard: 3,
    seated: 2,
    standing: 1,
    booked: 3,
    capacity: 29,
    placesFree: 25,
    full: false,
    carried: 4,
  });
});

test("e-jeep: 29 places taken is full, and the count never goes below zero", () => {
  const seats = Array.from({ length: 19 }, (_, i) => i + 1);
  const standing = Array.from({ length: 10 }, (_, i) => i + 1);
  const full = manifestLoad({ run: run(0), reservations: [ticket({ status: "boarded", seats, standing })] });
  assert.equal(full.placesFree, 0);
  assert.equal(full.full, true);
  const over = manifestLoad({
    run: run(0),
    reservations: [ticket({ status: "boarded", seats, standing }), ticket({ status: "boarded", seats: [1] })],
  });
  assert.equal(over.placesFree, 0);
});

test("e-jeep: what an old server cannot do", () => {
  assert.deepEqual(ejeepServerRules({}), {
    sendsHops: false,
    boardsAnywhere: false,
    answersBookingsBeforeArriving: true,
    canEndTrip: false,
  });
  const load = manifestLoad({ run: run(0), reservations: [] });
  assert.deepEqual(ejeepServerRules({ load }), {
    sendsHops: true,
    boardsAnywhere: true,
    answersBookingsBeforeArriving: false,
    canEndTrip: true,
  });
});

test("e-jeep: a refused repeat of a check-in counts as done when the list already shows it", () => {
  assert.equal(checkInAlreadyDone("board", "boarded"), true);
  // Boarded, and already off again.
  assert.equal(checkInAlreadyDone("board", "completed"), true);
  assert.equal(checkInAlreadyDone("no_show", "no_show"), true);
  assert.equal(checkInAlreadyDone("board", "confirmed"), false);
  assert.equal(checkInAlreadyDone("board", "no_show"), false);
  assert.equal(checkInAlreadyDone("no_show", "boarded"), false);
  assert.equal(checkInAlreadyDone("board", undefined), false);
});

// --- E-trike ----------------------------------------------------------------------------

test("e-trike: no waiting points from an old server; everyone waits at the stop", () => {
  assert.deepEqual(spotWaitsOf({}), []);
  assert.deepEqual(spotWaitsOf(null), []);
  const spot = { id: 1, lat: 18, lon: 121, nextStopId: 2, label: "Between A and B" };
  assert.deepEqual(spotWaitsOf({ spotWaits: [spot] }), [spot]);
  assert.deepEqual(waitingAt({ waitingCount: 3 }), { total: 3, atStop: 3, onRoad: 0 });
  assert.deepEqual(waitingAt({ waitingCount: 3, spotWaitingCount: 2 }), { total: 3, atStop: 1, onRoad: 2 });
  assert.deepEqual(waitingAt({ waitingCount: 1, spotWaitingCount: 2 }), { total: 1, atStop: 0, onRoad: 2 });
});

// --- The sheet ----------------------------------------------------------------------------

test("the code sheet: four digits, one send, and never the word PIN on screen", () => {
  const sheet = readFileSync(new URL("../components/trip/PickupCodeSheet.tsx", import.meta.url), "utf8");
  assert.match(sheet, /Ask the passenger for the 4-digit code/);
  assert.match(sheet, /disabled=\{code\.length !== 4 \|\| locked\}/);
  assert.match(sheet, /loading=\{busy\}/);
  const lib = readFileSync(new URL("./old-server.ts", import.meta.url), "utf8");
  const onScreen = (src: string) => src.match(/"[^"\n]*"|>[^<>{}]+</g)?.filter((s) => !/PICKUP_PIN_/.test(s)) ?? [];
  for (const text of [...onScreen(sheet), ...onScreen(lib)]) assert.doesNotMatch(text, /\bPIN\b|pilot/i, text);
});
