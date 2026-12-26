/** The offer screen: its three numbers, and declining (release 2, D07). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DECLINE_OPTIONS,
  fareConfirmPollMs,
  legText,
  offerPaymentText,
  offerTiles,
  tripListFare,
  tripPanelTexts,
} from "./offer-view";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("offer tiles: the server's own distances and fare", () => {
  assert.deepEqual(
    offerTiles({ pickupLegKm: 1.4, pickupLegApproximate: false, distanceKm: 2, fareAmount: 67 }),
    {
      toPickup: "1.4 km",
      trip: "2.0 km",
      fare: "₱67",
      fareA11y: "Fare, 67.00 pesos",
      legsA11y: "To pickup, 1.4 km. Trip, 2.0 km.",
    },
  );
  assert.equal(offerTiles({ pickupLegKm: 1.4, distanceKm: 2, fareAmount: 67.5 }).fare, "₱67.50");
});

test("offer tiles: a guessed distance says about", () => {
  const tiles = offerTiles({ pickupLegKm: 1.44, pickupLegApproximate: true, distanceKm: 2, fareAmount: 67 });
  assert.equal(tiles.toPickup, "about 1.4 km");
  // Only the driver's own leg is guessed.
  assert.equal(tiles.trip, "2.0 km");
  assert.match(tiles.legsA11y, /^To pickup, about 1\.4 km\./);
});

test("offer tiles: an old server's offer has no pickup distance: --, never 0", () => {
  assert.deepEqual(offerTiles({ distanceKm: 2, fareAmount: 56 }), {
    toPickup: "--",
    trip: "2.0 km",
    fare: "₱56",
    fareA11y: "Fare, 56.00 pesos",
    legsA11y: "To pickup, not known. Trip, 2.0 km.",
  });
  assert.deepEqual(
    offerTiles({ pickupLegKm: null, pickupLegApproximate: true, distanceKm: null, fareAmount: null }),
    { toPickup: "--", trip: "--", fare: "--", fareA11y: "Fare, not known", legsA11y: "To pickup, not known. Trip, not known." },
  );
});

test("a driver already at the pickup does not read 0.0 km", () => {
  assert.equal(legText(0), "under 0.1 km");
  assert.equal(legText(0.04, true), "under 0.1 km");
  assert.equal(legText(0.05), "0.1 km");
  assert.equal(legText(12.34), "12.3 km");
});

test("payment line: cash, and how many people", () => {
  assert.equal(offerPaymentText(undefined), "Cash · 1 passenger");
  assert.equal(offerPaymentText(1), "Cash · 1 passenger");
  assert.equal(offerPaymentText(3), "Cash · 3 passengers");
});

test("the trip panel says cash with the fare: on its tile and under the passenger's name", () => {
  assert.deepEqual(tripPanelTexts({ status: "accepted", passengerCount: 1, fareAmount: 56 }), {
    fare: "Cash ₱56",
    fareA11y: "Fare, cash, 56.00 pesos",
    passenger: "1 passenger · Cash ₱56",
    passengerA11y: "1 passenger, cash, 56.00 pesos",
  });
  assert.equal(
    tripPanelTexts({ status: "in_progress", passengerCount: 3, fareAmount: 67.5 }).passenger,
    "3 passengers · Cash ₱67.50",
  );
  // No fare: only the people, and no "Cash --".
  assert.deepEqual(tripPanelTexts({ status: "accepted", fareAmount: null }), {
    fare: "--",
    fareA11y: "Fare, not known",
    passenger: "1 passenger",
    passengerA11y: "1 passenger",
  });
});

test("a cancelled ride is not paid: \"No charge\" on its page and in the list, also aloud", () => {
  // The server keeps the number the fare had.
  for (const cancelStage of ["accepted", "arrived", null, undefined] as const) {
    const trip = { status: "cancelled", cancelStage, passengerCount: 1, fareAmount: 56 } as const;
    assert.deepEqual(tripPanelTexts(trip), {
      fare: "No charge",
      fareA11y: "Fare, no charge",
      passenger: "1 passenger",
      passengerA11y: "1 passenger",
    });
    assert.deepEqual(tripListFare(trip), { text: "No charge", a11y: "no charge" });
  }
  // Closed by the office on the road: it may have been paid, so nothing is promised, as in the passenger's app.
  const stopped = { status: "cancelled", cancelStage: "in_progress", passengerCount: 2, fareAmount: 56 } as const;
  assert.deepEqual(tripPanelTexts(stopped), {
    fare: "--",
    fareA11y: "Fare, not known",
    passenger: "2 passengers",
    passengerA11y: "2 passengers",
  });
  assert.deepEqual(tripListFare(stopped), { text: "--", a11y: "fare not known" });
});

test("the list keeps the fare of every other ride", () => {
  assert.deepEqual(tripListFare({ status: "completed", fareAmount: 56 }), { text: "₱56", a11y: "fare ₱56" });
  assert.deepEqual(tripListFare({ status: "accepted", fareAmount: 67.5 }), { text: "₱67.50", a11y: "fare ₱67.50" });
  assert.deepEqual(tripListFare({ status: "completed", fareAmount: null }), { text: "--", a11y: "fare not known" });
});

test("wiring: the page of a trip and the list both take the fare from here", () => {
  assert.match(read("../app/trip/[id].tsx"), /const texts = tripPanelTexts\(trip\);/);
  const list = read("../app/(tabs)/trips.tsx");
  assert.match(list, /const fare = tripListFare\(trip\);/);
  assert.match(list, /\$\{statusLabel\(trip\.status\)\}, \$\{fare\.a11y\}`\}/);
  assert.doesNotMatch(list, /pesoText|fareAmount/);
  // The words stand beside "Cancelled": at the right, with large text, they took the room of the address.
  assert.match(list, /const free = noCharge\(trip\);/);
  assert.match(list, /<StatusPill status=\{trip\.status\} \/>\s*\{free && <Text [^\n]*>\{fare\.text\}<\/Text>\}/);
  assert.match(list, /\{!free && <Text style=\{\[styles\.fare, [^\n]*>\{fare\.text\}<\/Text>\}/);
});

test("the trip is read every 2 s while the passenger decides, else every 5 s", () => {
  const ask = { estimateFareAmount: 68, newFareAmount: 82, expiresAt: "2026-12-24T00:00:00Z", secondsLeft: 9 };
  assert.equal(fareConfirmPollMs({ fareConfirm: { ...ask, status: "pending" } }), 2000);
  assert.equal(fareConfirmPollMs({ fareConfirm: { ...ask, status: "kept" } }), 5000);
  assert.equal(fareConfirmPollMs({ fareConfirm: null }), 5000);
  assert.equal(fareConfirmPollMs({}), 5000);
});

test("declining: three reasons the server knows, and a way back", () => {
  assert.deepEqual(DECLINE_OPTIONS, [
    { reason: "too_far", label: "Too far" },
    { reason: "vehicle_issue", label: "Vehicle issue" },
    { reason: "other", label: "Other" },
  ]);
  const panel = read("../components/RideOfferPanel.tsx");
  assert.match(panel, /title="Why are you declining\?"/);
  assert.match(panel, /title="Keep this request"/);
  // Back and a tap outside keep the request too.
  assert.match(panel, /onRequestClose=\{keepRequest\}/);
  assert.match(panel, /onScrimPress=\{keepRequest\}/);
  // The countdown shows in the sheet as well, and the sheet goes when the offer ends.
  assert.match(panel, /visible=\{inFront && declineOpen && secondsLeft > 0\}/);
  assert.equal(panel.match(/<OfferTimer /g)?.length, 2);
});

test("wiring: the panel shows the server's numbers and works nothing out", () => {
  const panel = read("../components/RideOfferPanel.tsx");
  assert.match(panel, /offerTiles\(trip\)/);
  assert.doesNotMatch(panel, /toFixed|fareAmount|distanceKm|pickupLegKm/);
  for (const label of ["To pickup", "Trip"]) assert.ok(panel.includes(`label="${label}"`), label);
  // Aloud too: the fare by itself, both distances as one.
  assert.match(panel, /accessibilityLabel=\{tiles\.fareA11y\}[\s\S]*?\{tiles\.fare\}/);
  assert.match(panel, /<View accessible accessibilityLabel=\{tiles\.legsA11y\} style=\{styles\.tiles\}>/);
  // No minutes: nobody can promise them.
  assert.doesNotMatch(panel, /\bmin\b/);
  assert.match(panel, /cleanAddress\(trip\.pickupAddress,/);
  assert.match(panel, /cleanAddress\(trip\.dropoffAddress,/);
  // Accept sits outside the scrolling part, above the phone's own bar.
  const footer = panel.slice(panel.indexOf("</ScrollView>"));
  assert.match(footer, /insets\.bottom/);
  assert.match(footer, /title="Accept ride"/);
});

test("wiring: a decline still being sent when the offer ends does not hold the driver on a dead offer", () => {
  const screen = read("../app/trip/[id].tsx");
  const effect = screen.slice(screen.indexOf("const ended = offerEnded("), screen.indexOf("[wasOffer, trip?.status"));
  // The driver said no, so it closes without the "has ended" message.
  assert.match(effect, /closeEndedOffer\(\{ quiet: declineInFlight\.current \}\)/);
  assert.doesNotMatch(screen, /acceptInFlight\.current \|\| declineInFlight\.current \|\| offerAnswered/);
  // A late answer to that decline must not leave Home as well.
  const decline = screen.slice(screen.indexOf("const onDecline ="), screen.indexOf("const knownTrip ="));
  assert.match(decline, /if \(offerClosed\.current\) return;/);
});

test("wiring: the phone stops buzzing at the tap, for Accept as for Decline", () => {
  const screen = read("../app/trip/[id].tsx");
  for (const [from, to] of [
    ["const onAccept =", "sendAccept()"],
    ["const onDecline =", "declineTrip.mutate("],
  ]) {
    const start = screen.indexOf(from);
    assert.match(screen.slice(start, screen.indexOf(to, start)), /Vibration\.cancel\(\)/, from);
  }
});

test("wiring: the trip screen uses the panel for an offer, and never says Est. fare", () => {
  const screen = read("../app/trip/[id].tsx");
  assert.match(screen, /isMatched \? \(/);
  assert.match(screen, /<RideOfferPanel/);
  assert.doesNotMatch(screen, /Why are you declining|title="Accept ride"/);
  // One answer at a time, whichever button is tapped first.
  assert.match(screen, /if \(declineInFlight\.current \|\| acceptInFlight\.current\) return;/);
  assert.match(screen, /if \(!offerFresh \|\| acceptInFlight\.current \|\| declineInFlight\.current\) return;/);
  assert.match(screen, /fareConfirmPollMs\(/);
  for (const file of ["../app/trip/[id].tsx", "../components/RideOfferPanel.tsx", "../app/(tabs)/index.tsx"]) {
    assert.doesNotMatch(read(file), /Est\. fare|Estimated fare/, file);
  }
});
