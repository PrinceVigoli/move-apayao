import assert from "node:assert/strict";
import { test } from "node:test";
import type { NearbyDriver } from "@workspace/api-client-react";
import {
  ctrikeNearbyLabel,
  ctrikePopupView,
  nearbyCountKnown,
  pickupEtaSeconds,
  tripClassLabel,
  tripNoDriverMessage,
  tripNoDriverTitle,
  tripSearchingTitle,
} from "./ctrike-view";

const juan: NearbyDriver = { userId: "u1", vehicleType: "c-trike", serviceClass: "ctrike", isAvailable: true, firstName: "Juan", fullName: "Juan", avatarUrl: "https://x/a.jpg", rating: 4.76, isNewDriver: false, plateNumber: "ABC 123", vehicleColor: "Red", distanceKm: 0.346, currentLat: 18, currentLon: 121 };
test("ctrikePopupView", () => assert.deepEqual(ctrikePopupView(juan, 40), {
  firstName: "Juan", photoUrl: "https://x/a.jpg", ratingText: "4.8 ★", plateText: "ABC 123", colourText: "Red",
  distanceText: "350 m away", fareText: "from ₱40",
  accessibilityLabel: "Juan, rating 4.8, plate ABC 123, Red, 350 m away, from ₱40" }));
test("ctrikePopupView fallbacks", () => {
  const v = ctrikePopupView({ ...juan, firstName: null, fullName: "  ", avatarUrl: null, isNewDriver: true, plateNumber: null, vehicleColor: null, distanceKm: 2.345 }, undefined);
  assert.deepEqual([v.firstName, v.photoUrl, v.ratingText, v.plateText, v.colourText, v.distanceText, v.fareText],
    ["C-trike driver", null, "New driver", "Plate not set", null, "2.3 km away", null]);
  assert.equal(v.accessibilityLabel, "C-trike driver, New driver, plate not set, 2.3 km away");
  assert.deepEqual([0.996, 0.004].map((km) => ctrikePopupView({ ...juan, distanceKm: km }, 40).distanceText), ["1.0 km away", "10 m away"]);
});
// GET /drivers/nearby sends firstName and isNewDriver, not the full name or trip count (contract section 6).
test("ctrikePopupView reads firstName", () => {
  assert.equal(ctrikePopupView({ ...juan, firstName: "Juan", fullName: undefined }, 40).firstName, "Juan");
  assert.equal(ctrikePopupView({ ...juan, firstName: "Juan", fullName: "Pedro Santos" }, 40).firstName, "Juan");
});
test("ctrikePopupView reads isNewDriver", () => {
  const fresh = ctrikePopupView({ ...juan, isNewDriver: true, rating: 4.76 }, 40);
  assert.equal(fresh.ratingText, "New driver");
  assert.equal(fresh.accessibilityLabel, "Juan, New driver, plate ABC 123, Red, 350 m away, from ₱40");
  const rated = ctrikePopupView({ ...juan, isNewDriver: false, rating: 4.76 }, 40);
  assert.equal(rated.ratingText, "4.8 ★");
  assert.equal(rated.accessibilityLabel, "Juan, rating 4.8, plate ABC 123, Red, 350 m away, from ₱40");
});
test("ctrikePopupView never shows 0.0 stars", () => {
  const unrated = ctrikePopupView({ ...juan, isNewDriver: undefined, rating: 0 }, 40);
  assert.equal(unrated.ratingText, "New driver");
  assert.match(unrated.accessibilityLabel, /^Juan, New driver,/);
});
test("ctrikePopupView name falls back to the first word of fullName (older server), then C-trike driver", () => {
  assert.equal(ctrikePopupView({ ...juan, firstName: null, fullName: "Juan Dela Cruz" }, 40).firstName, "Juan");
  assert.equal(ctrikePopupView({ ...juan, firstName: undefined, fullName: "  Juan Dela Cruz " }, 40).firstName, "Juan");
  assert.equal(ctrikePopupView({ ...juan, firstName: null, fullName: null }, 40).firstName, "C-trike driver");
  assert.equal(ctrikePopupView({ ...juan, firstName: undefined, fullName: undefined }, 40).firstName, "C-trike driver");
});
// P11: this driver's own price, once there is a destination.
test("ctrikePopupView price", () => {
  const about = ctrikePopupView(juan, 40, { fareAmount: 68, pickupLegKm: 1.5, approximate: false });
  assert.equal(about.fareText, "About ₱68 to your pickup and trip");
  assert.match(about.accessibilityLabel, /, About ₱68 to your pickup and trip$/);
  assert.equal(ctrikePopupView(juan, 40, "loading").fareText, "Getting the fare…");
  // No destination, a failed answer or an older server.
  assert.equal(ctrikePopupView(juan, 40, null).fareText, "from ₱40");
  assert.equal(ctrikePopupView(juan, 40, undefined).fareText, "from ₱40");
  assert.equal(ctrikePopupView(juan, undefined, null).fareText, null);
});
test("ctrikeNearbyLabel", () => assert.deepEqual([0, 1, 3].map(ctrikeNearbyLabel), ["0 c-trikes nearby", "1 c-trike nearby", "3 c-trikes nearby"]));
// "0 c-trikes nearby" beside four of them: the list was of the middle of the province.
test("the number of c-trikes is known only for the place where it was counted", () => {
  const luna = { lat: 18.334, lon: 121.374 };
  const flora = { lat: 18.215, lon: 121.418 };
  const known = (over: Partial<Parameters<typeof nearbyCountKnown>[0]>) =>
    nearbyCountKnown({ place: luna, known: false, asking: true, countedAt: luna, ...over });
  assert.equal(known({ known: true, asking: false }), true);
  assert.equal(known({ place: null, known: true, asking: false }), false, "the phone has no position yet");
  // A better position, another trip or number of passengers: the number does not come and go.
  assert.equal(known({}), true);
  assert.equal(known({ place: { lat: luna.lat + 0.0005, lon: luna.lon } }), true);
  assert.equal(known({ place: flora }), false, "the pickup was moved to another town");
  assert.equal(known({ place: flora, known: true, asking: false }), true, "and its own list came");
  assert.equal(known({ countedAt: null }), false, "no list came yet");
  assert.equal(known({ asking: false }), false, "the list failed, or there is no signal");
});
test("trip copy", () => {
  assert.deepEqual(["ctrike", "any", "etrike", null, undefined].map(tripSearchingTitle),
    ["Finding a c-trike…", "Finding a c-trike…", "Looking for a driver…", "Finding a c-trike…", "Finding a c-trike…"]);
  assert.deepEqual(["ctrike", "any", "etrike", null, undefined].map(tripNoDriverTitle),
    ["No c-trike available", "No c-trike available", "No driver available", "No c-trike available", "No c-trike available"]);
});
test("time to the pickup", () => {
  // 1 000 m straight line × 1.3 at 20 km/h = 234 s
  assert.equal(Math.round(pickupEtaSeconds({ lat: 18, lon: 121 }, { lat: 18 + 1000 / 111_195, lon: 121 })), 234);
});

// Phone test 2026-12-23: a no-driver c-trike trip has vehicleClass null, and
// the notice said "an available trike".
test("tripNoDriverMessage names the class that was booked", () => {
  assert.equal(
    tripNoDriverMessage("ctrike"),
    "We couldn't find an available c-trike nearby. Please try booking again in a little while.",
  );
  assert.match(tripNoDriverMessage("etrike"), /available e-trike nearby/);
  assert.match(tripNoDriverMessage(null), /available c-trike nearby/);
  assert.doesNotMatch(tripNoDriverMessage(undefined), /an available trike/);
});

test("tripClassLabel falls back to the booked class", () => {
  assert.equal(tripClassLabel({ vehicleClass: null, requestedClass: "ctrike" }), "C-trike");
  assert.equal(tripClassLabel({ vehicleClass: "etrike", requestedClass: "ctrike" }), "E-trike");
  assert.equal(tripClassLabel({}), undefined);
});
