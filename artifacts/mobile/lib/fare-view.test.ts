import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bookButtonTitle,
  fareChangedMessage,
  fareView,
  fareWentUp,
  kmText,
  loadingFareView,
  peso,
  shownFare,
  type FareEstimate,
} from "./fare-view";

const route = { distanceKm: 2.04, source: "google" } as FareEstimate["route"];
const near: FareEstimate = {
  route, fareAmount: 68, tripKm: 2.04, pickupLegKm: 1.46, pickupLegApproximate: false, tripOnlyFareAmount: 56,
};
const nobody: FareEstimate = { ...near, fareAmount: 56, pickupLegKm: null };
const oldServer: FareEstimate = { route, fareAmount: 56 };

test("peso: no centavos unless there are some", () => {
  assert.deepEqual([68, 67.5, 0, 1234, 67.999].map(peso), ["₱68", "₱67.50", "₱0", "₱1234", "₱68"]);
});

test("a c-trike is near: both parts and the total", () => {
  assert.deepEqual(fareView(near), {
    rows: [
      { label: "Nearby c-trike to you", value: "1.5 km" },
      { label: "Your trip", value: "2.0 km · about 6 min" },
      { label: "Fare estimate (cash)", value: "₱68" },
    ],
    notes: ["Fixed when a driver accepts. It can change a little if a different driver takes the ride."],
  });
});

test("the ride's minutes stand behind its km, always with about, and there are none without km", () => {
  const trip = (km: number | undefined) =>
    fareView({ fareAmount: 56, tripKm: km }).rows.find((row) => row.label === "Your trip")?.value;
  assert.equal(trip(5.6), "5.6 km · about 17 min");
  assert.equal(trip(21.5), "21.5 km · about 1 h 5 min");
  assert.equal(trip(undefined), undefined);
});

test("a guessed distance says about", () => {
  assert.equal(fareView({ ...near, pickupLegApproximate: true }).rows[0]?.value, "about 1.5 km");
});

test("a c-trike right beside them is never 0.0 km away: the words of the driver's app", () => {
  assert.deepEqual([0, 0.049, 0.05, 0.1, 1.46].map((km) => kmText(km)), ["under 0.1 km", "under 0.1 km", "0.1 km", "0.1 km", "1.5 km"]);
  assert.equal(kmText(0.02, true), "under 0.1 km");
  assert.equal(kmText(0.06, true), "about 0.1 km");
  const beside = fareView({ ...near, pickupLegKm: 0, pickupLegApproximate: true, tripKm: 0.04 });
  assert.deepEqual(beside.rows.map((row) => row.value), ["under 0.1 km", "under 0.1 km · about 1 min", "₱68"]);
});

test("nobody online: trip only, and says so", () => {
  const view = fareView(nobody);
  assert.deepEqual(view.rows, [
    { label: "Driver to you", value: "added later" },
    { label: "Your trip", value: "2.0 km · about 6 min" },
    { label: "Fare estimate (cash)", value: "₱56" },
  ]);
  assert.deepEqual(view.notes, [
    "No c-trike is online near you now. This is for your trip only. The driver's distance to you is added when one accepts.",
  ]);
});

test("an older server: the trip only, and no words about a driver", () => {
  assert.deepEqual(fareView(oldServer), {
    rows: [
      { label: "Your trip", value: "2.0 km · about 6 min" },
      { label: "Fare estimate (cash)", value: "₱56" },
    ],
    notes: [],
  });
});

test("while the fare loads the card has the lines it will have, so the panel and the map keep still", () => {
  for (const [nearby, fare] of [[4, near], [0, nobody]] as const) {
    const loading = loadingFareView(nearby);
    assert.deepEqual(loading.rows.map((row) => row.label), fareView(fare).rows.map((row) => row.label));
    assert.deepEqual(loading.notes, fareView(fare).notes);
    // No number that is not the fare's.
    for (const row of loading.rows) assert.equal(row.value, "…");
  }
});

test("without a list of c-trikes the card does not say that nobody is online", () => {
  assert.deepEqual(loadingFareView(null), loadingFareView(1));
});

test("button titles", () => {
  assert.equal(bookButtonTitle(near, false), "Book a ride · ₱68");
  // A quiet refresh keeps the price that is there.
  assert.equal(bookButtonTitle(near, true), "Book a ride · ₱68");
  assert.equal(bookButtonTitle(null, true), "Getting the fare…");
  assert.equal(bookButtonTitle(null, false), "Choose where to go");
});

test("the booking carries the price on the button and the distance that belongs to it", () => {
  assert.deepEqual(shownFare(near), { shownFareAmount: 68, shownPickupLegKm: 1.46 });
  assert.deepEqual(shownFare(nobody), { shownFareAmount: 56, shownPickupLegKm: null });
  assert.deepEqual(shownFare(oldServer), { shownFareAmount: 56 }, "left out, not null");
  for (const fare of [near, nobody, oldServer, { ...near, fareAmount: 67.499999 }]) {
    assert.equal(bookButtonTitle(fare, false), `Book a ride · ${peso(shownFare(fare).shownFareAmount!)}`);
  }
});

test("only a higher price is asked again", () => {
  assert.equal(fareWentUp(near, { ...near, fareAmount: 74 }), true);
  assert.equal(fareWentUp(near, { ...near, fareAmount: 68.000001 }), false);
  assert.equal(fareWentUp(near, nobody), false);
  assert.equal(fareChangedMessage(74), "The fare changed to ₱74. Tap Book again.");
});
