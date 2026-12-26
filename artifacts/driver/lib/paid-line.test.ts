/** "₱67 received" on the C-trike Home: its words, and how long it stays. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { paidLine, paidLineMsLeft } from "./paid-line";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const ride = { tripId: 7, fareAmount: 67, finishedAt: 1_000_000 };
const before = { pesos: 473, trips: 6, readAt: 999_000 };
const after = { pesos: 540, trips: 7, readAt: 1_000_400 };

test("the first line says what the driver got", () => {
  assert.equal(paidLine(ride, after).title, "₱67 received");
  assert.equal(paidLine(ride, after).titleA11y, "67.00 pesos received");
  assert.equal(paidLine({ ...ride, fareAmount: 67.5 }, after).title, "₱67.50 received");
  // Never "₱0 received" or "-- received".
  for (const fareAmount of [null, 0]) {
    assert.equal(paidLine({ ...ride, fareAmount }, after).title, "Ride finished");
    assert.equal(paidLine({ ...ride, fareAmount }, after).titleA11y, "Ride finished");
  }
});

test("the second line is today with this ride", () => {
  const line = paidLine(ride, after);
  assert.equal(line.todayKnown, true);
  assert.equal(line.today, "₱540 today · 7 trips");
  assert.equal(line.todayA11y, "Earned today: 540.00 pesos, 7 trips.");
  assert.equal(paidLine(ride, { ...after, pesos: 67, trips: 1 }).today, "₱67 today · 1 trip");
});

test("a sum from before the ride is not said; its place is as wide as the words that come", () => {
  const line = paidLine(ride, before);
  assert.equal(line.todayKnown, false);
  assert.equal(line.today, paidLine(ride, after).today);
  // Read in the very moment it was finished: nobody knows if the ride is in it.
  assert.equal(paidLine(ride, { ...after, readAt: ride.finishedAt }).todayKnown, false);
  // Never read on this phone.
  const never = paidLine(ride, { pesos: 0, trips: 0, readAt: 0 });
  assert.equal(never.todayKnown, false);
  assert.equal(never.today, "₱67 today · 1 trip");
  assert.equal(paidLine({ ...ride, fareAmount: null }, before).today, "₱473 today · 7 trips");
});

test("just past midnight today has no trip yet, so this ride is not in it", () => {
  assert.equal(paidLine(ride, { pesos: 0, trips: 0, readAt: 1_000_400 }).todayKnown, false);
});

test("it stays its time in front of the driver, and time away does not count", () => {
  assert.equal(paidLineMsLeft({ ageMs: 200, seenMs: 0, staysMs: 8_000 }), 8_000);
  assert.equal(paidLineMsLeft({ ageMs: 30_000, seenMs: 5_000, staysMs: 8_000 }), 3_000);
  assert.equal(paidLineMsLeft({ ageMs: 30_000, seenMs: 9_000, staysMs: 8_000 }), 0);
  // A person who asked the phone for more time.
  assert.equal(paidLineMsLeft({ ageMs: 200, seenMs: 0, staysMs: 30_000 }), 30_000);
});

test("a minute after the ride it is not shown any more", () => {
  assert.equal(paidLineMsLeft({ ageMs: 60_000, seenMs: 0, staysMs: 8_000 }), 8_000);
  assert.equal(paidLineMsLeft({ ageMs: 60_001, seenMs: 0, staysMs: 8_000 }), 0);
  assert.equal(paidLineMsLeft({ ageMs: 60_001, seenMs: 5_000, staysMs: 120_000 }), 0);
  // The phone's clock was set back.
  assert.equal(paidLineMsLeft({ ageMs: -500_000, seenMs: 0, staysMs: 8_000 }), 8_000);
});

test("wiring: it counts only in front of the driver, goes for a request, and stays with its driver", () => {
  const hook = read("../hooks/useFinishedRide.ts");
  assert.match(hook, /useSyncExternalStore\(subscribeFinishedRide, getFinishedRide, getFinishedRide\)/);
  assert.match(hook, /const inFront = useScreenVisible\(\) && !detailsOpen;/);
  // Details left open before the ride would lie over it.
  assert.match(hook, /setDetailsOpen\(false\);\s*seenMs\.current = 0;/);
  assert.match(hook, /if \(!ride \|\| !inFront\) return;/);
  assert.match(hook, /setTimeout\(clearFinishedRide, left\)/);
  assert.match(hook, /if \(ride && request\) clearFinishedRide\(\);/);
  // Missing on some phones and on the web.
  assert.match(hook, /AccessibilityInfo\.getRecommendedTimeoutMillis\?\.\(FINISHED_RIDE_MS\)/);
  // Signed out: the next driver on this phone does not read it.
  assert.match(hook, /if \(!hasSession\(\)\) clearFinishedRide\(\);/);

  const home = read("../app/(tabs)/index.tsx");
  const trike = home.slice(home.indexOf("function OnDemandDriveScreen"));
  assert.match(trike, /useFinishedRide\(\{ detailsOpen, setDetailsOpen, request: !!incoming && offerSeconds > 0 \}\)/);
  assert.match(trike, /paid: paid !== null,/);
  assert.match(trike, /dataUpdatedAt: earningsReadAt,/);
  assert.match(trike, /readAt: earningsReadAt \}/);
  assert.match(trike, /openTrip\(paid\.tripId, ratePassengerPath\(paid\.tripId\)\);\s*clearFinishedRide\(\);/);
  // With large text on a small phone it lies over the small cards, not under them.
  assert.match(trike, /noticesInFront=\{notice === "offer" \|\| notice === "paid"\}/);
});

test("wiring: only the first line is announced, and an unknown sum is hidden from the eye and the screen reader", () => {
  const view = read("../components/PaidNotice.tsx");
  assert.equal(view.match(/accessibilityLiveRegion/g)?.length, 1);
  assert.match(view, /accessibilityLiveRegion="polite"\s*accessibilityLabel=\{line\.titleA11y\}/);
  assert.match(view, /opacity: line\.todayKnown \? 1 : 0/);
  assert.match(view, /importantForAccessibility=\{line\.todayKnown \? "auto" : "no-hide-descendants"\}/);
  assert.match(view, /accessibilityElementsHidden=\{!line\.todayKnown\}/);
  assert.match(view, /title="Rate passenger"\s*variant="outline"\s*wrap/);
});
