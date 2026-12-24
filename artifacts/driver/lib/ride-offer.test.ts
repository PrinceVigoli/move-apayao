/**
 * Review 2026-12-23: ride offers expired before C-trike drivers could
 * accept (D1), and a late Accept showed "Could not accept / Trip not
 * available to accept" (D10).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  OFFER_ENDED_MESSAGE,
  OFFER_POLL_MS,
  OFFER_SEEN_DELAY_MAX_MS,
  OFFER_VIBRATION_PATTERN,
  OfferClock,
  OfferAutoOpen,
  claimTripScreen,
  isOfferGoneError,
  isOfferPush,
  liveOffer,
  offerEnded,
  offerPath,
  offerPushSilentInForeground,
  offerSecondsLeftSince,
  receivesRideOffers,
  resetTripScreen,
  tripPushTap,
  tripScreenShowing,
} from "./ride-offer";
import { setDeviceOffline } from "./offline-errors";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const t0 = Date.parse("2026-12-23T05:53:00.000Z");
const offer = (id: number, expiresIn = 30_000, status = "matched") => ({
  id,
  status,
  matchedAt: new Date(t0).toISOString(),
  offerExpiresAt: new Date(t0 + expiresIn).toISOString(),
});

test("only the C-trike build gets ride offers (LGU e-jeep and e-trike never do)", () => {
  assert.equal(receivesRideOffers("trike"), true);
  assert.equal(receivesRideOffers("ejeep"), false);
});

test("offers are read every 3 s, and the vibration pattern buzzes", () => {
  assert.equal(OFFER_POLL_MS, 3_000);
  assert.ok(OFFER_VIBRATION_PATTERN.some((ms, i) => i % 2 === 1 && ms > 0));
});

test("liveOffer: the first matched trip with time left", () => {
  const clock = new OfferClock();
  const trips = [offer(1, 30_000, "completed"), offer(2, 5_000), offer(3)];
  assert.equal(liveOffer(trips, t0, clock)?.id, 2);
  // Trip 2's countdown ran out (a list kept from before): trip 3 is the offer.
  assert.equal(liveOffer(trips, t0 + 6_000, clock)?.id, 3);
  assert.equal(liveOffer(trips, t0 + 31_000, clock), undefined);
  assert.equal(liveOffer(undefined, t0, clock), undefined);
  assert.equal(liveOffer([offer(4, 30_000, "accepted")], t0, clock), undefined);
});

test("OfferAutoOpen: each offer opens once, only while online", () => {
  const auto = new OfferAutoOpen();
  assert.equal(auto.take({ online: false, offerId: 7, showing: false }), false);
  assert.equal(auto.take({ online: true, offerId: undefined, showing: false }), false);
  assert.equal(auto.take({ online: true, offerId: 7, showing: false }), true);
  // Declined or went back: the same offer never opens again.
  assert.equal(auto.take({ online: true, offerId: 7, showing: false }), false);
  // A new offer opens.
  assert.equal(auto.take({ online: true, offerId: 8, showing: false }), true);
});

test("OfferAutoOpen: an offer already on screen (from the Home card) counts as opened", () => {
  const auto = new OfferAutoOpen();
  assert.equal(auto.take({ online: true, offerId: 9, showing: true }), false);
  assert.equal(auto.take({ online: true, offerId: 9, showing: false }), false);
  assert.equal(offerPath(9), "/trip/9");
});

test("isOfferGoneError: the server's 'not available' answers, not signal problems", () => {
  const apiError = (status: number, error?: string) =>
    Object.assign(new Error(error ?? `HTTP ${status}`), { status, data: error ? { error } : null });
  assert.equal(isOfferGoneError(apiError(400, "Trip not available to accept")), true);
  assert.equal(isOfferGoneError(apiError(400, "Trip not available to decline")), true);
  assert.equal(isOfferGoneError(apiError(404, "Trip not found")), true);
  assert.equal(isOfferGoneError(apiError(409)), true);
  assert.equal(isOfferGoneError(apiError(400, "Invalid trip ID")), false);
  assert.equal(isOfferGoneError(apiError(500, "Server error")), false);
  assert.equal(isOfferGoneError(Object.assign(new TypeError("Network request failed"))), false);
  setDeviceOffline(true);
  try {
    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    assert.equal(isOfferGoneError(timeout), false);
  } finally {
    setDeviceOffline(false);
  }
});

test("offerEnded: countdown at 0, refused read, or released before accepting", () => {
  const base = { wasOffer: true, status: "matched", secondsLeft: 12, readErrorStatus: null };
  assert.equal(offerEnded(base), false);
  assert.equal(offerEnded({ ...base, secondsLeft: 0 }), true);
  // Given to another driver: reading the trip is refused.
  assert.equal(offerEnded({ ...base, readErrorStatus: 403 }), true);
  assert.equal(offerEnded({ ...base, readErrorStatus: 404 }), true);
  // A failed read for lack of signal is not an end.
  assert.equal(offerEnded({ ...base, readErrorStatus: 500 }), false);
  for (const status of ["requested", "cancelled", "expired"]) {
    assert.equal(offerEnded({ ...base, status }), true, status);
  }
  for (const status of ["accepted", "arrived", "in_progress", "completed"]) {
    assert.equal(offerEnded({ ...base, status, secondsLeft: 0 }), false, status);
  }
  assert.equal(offerEnded({ ...base, status: undefined, secondsLeft: 0 }), false);
  // Never an offer on this screen (an old trip opened from the list).
  assert.equal(offerEnded({ ...base, wasOffer: false, secondsLeft: 0, status: "cancelled" }), false);
});

test("the ended message is plain words", () => {
  assert.equal(OFFER_ENDED_MESSAGE, "This ride request has ended. Wait for the next one.");
});

test("wiring: the tabs layout mounts the watcher for the C-trike build only", () => {
  const layout = read("../app/(tabs)/_layout.tsx");
  assert.match(layout, /\{receivesRideOffers\(APP_VARIANT\) && <RideOfferWatcher \/>\}/);
  const watcher = read("../components/RideOfferWatcher.tsx");
  assert.match(watcher, /refetchInterval: isOnline \? OFFER_POLL_MS : false/);
  assert.match(watcher, /offerAutoOpen\.take\(/);
  assert.match(watcher, /router\.push\(offerPath\(offerId\)/);
  assert.match(watcher, /LIVE_QUERY_TAG/);
  // Home shares the same query and poll, and shows a request the driver backed out of.
  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /queryKey: offerTripsQueryKey\(\)/);
  assert.match(home, /refetchInterval: isOnline \? OFFER_POLL_MS : false/);
  assert.match(home, /offer: !!incoming && offerSeconds > 0/);
  assert.match(home, /New ride request · \$\{offerSeconds\} s/);
});

test("wiring: the offer screen vibrates, closes at 0 and on a late accept", () => {
  const screen = read("../app/trip/[id].tsx");
  assert.match(screen, /Vibration\.vibrate\(\[\.\.\.OFFER_VIBRATION_PATTERN\], true\)/);
  assert.match(screen, /return \(\) => Vibration\.cancel\(\);/);
  assert.match(screen, /offerEnded\(\{/);
  assert.match(screen, /Alert\.alert\(OFFER_ENDED_TITLE, OFFER_ENDED_MESSAGE\)/);
  assert.match(screen, /router\.dismissTo\("\/"\)/);
  assert.match(screen, /if \(isOfferGoneError\(e\)\) \{\s*closeEndedOffer\(\);/);
  assert.doesNotMatch(screen, /Trip not available to accept/);
});

test("offerSecondsLeftSince: the device's own elapsed time, not the phone's date", () => {
  const trip = { matchedAt: new Date(t0).toISOString(), offerExpiresAt: new Date(t0 + 20_000).toISOString() };
  // Clock right, seen 2 s after the server made it: 18 s, then counts down.
  assert.equal(offerSecondsLeftSince(trip, t0 + 2_000, t0 + 2_000), 18);
  assert.equal(offerSecondsLeftSince(trip, t0 + 12_000, t0 + 2_000), 8);
  assert.equal(offerSecondsLeftSince(trip, t0 + 22_000, t0 + 2_000), 0);
  // Clock 60 s fast: the phone's date says it ended long ago, but it was
  // just seen; the full time (less the most it can be old) is left.
  const fast = 60_000;
  const seenFast = t0 + 1_000 + fast;
  assert.equal(offerSecondsLeftSince(trip, seenFast, seenFast), 20 - OFFER_SEEN_DELAY_MAX_MS / 1000);
  assert.equal(offerSecondsLeftSince(trip, seenFast + 10_000, seenFast), 5);
  assert.equal(offerSecondsLeftSince(trip, seenFast + 15_000, seenFast), 0);
  // A smaller skew (15 s fast) no longer cuts a 20 s offer to 5 s.
  assert.equal(offerSecondsLeftSince(trip, t0 + 16_000, t0 + 16_000), 15);
  // Clock 60 s slow: never more than the offer's own length.
  assert.equal(offerSecondsLeftSince(trip, t0 - 60_000, t0 - 60_000), 20);
  assert.equal(offerSecondsLeftSince(trip, t0 - 40_000, t0 - 60_000), 0);
  // 30 s nearest offer; an older server with no expiry (30 s from matchedAt).
  const nearest = { ...trip, offerExpiresAt: new Date(t0 + 30_000).toISOString() };
  assert.equal(offerSecondsLeftSince(nearest, t0 + 1_000, t0 + 1_000), 29);
  assert.equal(offerSecondsLeftSince({ ...trip, offerExpiresAt: null }, t0 + fast, t0 + fast), 25);
  // No matchedAt: the phone's clock is all there is.
  assert.equal(offerSecondsLeftSince({ offerExpiresAt: trip.offerExpiresAt, matchedAt: null }, t0, t0), 20);
});

test("a phone clock 60 s fast still opens the offer and does not end it at once", () => {
  const clock = new OfferClock();
  const now = t0 + 60_000 + 2_000;
  const trips = [offer(5, 20_000)];
  assert.equal(liveOffer(trips, now, clock)?.id, 5);
  const secondsLeft = clock.secondsLeft(trips[0], now + 1_000);
  assert.ok(secondsLeft > 0, `seconds left ${secondsLeft}`);
  assert.equal(offerEnded({ wasOffer: true, status: "matched", secondsLeft, readErrorStatus: null }), false);
  // It still ends: after its length has run on the device.
  assert.equal(liveOffer(trips, now + 20_000, clock), undefined);
  assert.equal(clock.secondsLeft(trips[0], now + 20_000), 0);
});

test("OfferClock: the first sighting sticks; a new matchedAt is a new offer", () => {
  const clock = new OfferClock();
  const trip = offer(6, 20_000);
  assert.equal(clock.firstSeen(trip, t0 + 1_000), t0 + 1_000);
  assert.equal(clock.firstSeen(trip, t0 + 9_000), t0 + 1_000);
  const again = { ...trip, matchedAt: new Date(t0 + 60_000).toISOString() };
  assert.equal(clock.firstSeen(again, t0 + 61_000), t0 + 61_000);
});

test("trip screen in front: claimed on focus, released only by its own claim", () => {
  resetTripScreen();
  assert.equal(tripScreenShowing(4), false);
  const releaseA = claimTripScreen(4);
  assert.equal(tripScreenShowing(4), true);
  assert.equal(tripScreenShowing(5), false);
  const releaseB = claimTripScreen(5);
  releaseA();
  assert.equal(tripScreenShowing(5), true);
  releaseB();
  assert.equal(tripScreenShowing(5), false);
});

test("a tapped ride-offer push never stacks a second offer screen", () => {
  const data = { type: "trip_offer", tripId: 11 };
  // The watcher already opened it: nothing new is pushed.
  assert.equal(tripPushTap({ variant: "trike", data, tripId: 11, showing: true, autoOpen: new OfferAutoOpen() }), "none");
  // Tapped first: it opens, and the watcher does not open it again.
  const auto = new OfferAutoOpen();
  assert.equal(tripPushTap({ variant: "trike", data, tripId: 11, showing: false, autoOpen: auto }), "push");
  assert.equal(auto.take({ online: true, offerId: 11, showing: false }), false);
  // Another trip push still opens its trip.
  const other = new OfferAutoOpen();
  assert.equal(tripPushTap({ variant: "ejeep", data: { tripId: 12 }, tripId: 12, showing: false, autoOpen: other }), "push");
  assert.equal(other.take({ online: true, offerId: 12, showing: false }), true);
});

test("a ride-offer push in the foreground is silent in the C-trike app only", () => {
  assert.equal(isOfferPush({ type: "trip_offer", tripId: 1 }), true);
  assert.equal(isOfferPush({ type: "trip_chat", tripId: 1 }), false);
  assert.equal(isOfferPush(null), false);
  assert.equal(offerPushSilentInForeground("trike", { type: "trip_offer", tripId: 1 }), true);
  assert.equal(offerPushSilentInForeground("ejeep", { type: "trip_offer", tripId: 1 }), false);
  assert.equal(offerPushSilentInForeground("trike", { type: "trip_chat", tripId: 1 }), false);
});

test("wiring: a tapped push checks the trip screen in front; the screen claims it", () => {
  const hook = read("../hooks/usePushNotifications.ts");
  assert.match(hook, /tripPushTap\(\{ variant: APP_VARIANT, data, tripId, showing: tripScreenShowing\(tripId\) \}\)/);
  assert.match(hook, /if \(action === "push"\) router\.push/);
  // What a push shows and plays in front: lib/offer-ring.test.ts.
  assert.match(hook, /foregroundBehaviour\(\{/);
  const screen = read("../app/trip/[id].tsx");
  assert.match(screen, /useFocusEffect\(/);
  assert.match(screen, /return claimTripScreen\(tripId\);/);
  const watcher = read("../components/RideOfferWatcher.tsx");
  assert.match(watcher, /tripScreenShowing\(offerId\)/);
});

test("wiring: the countdown and the offer screen use the device-measured clock", () => {
  const screen = read("../app/trip/[id].tsx");
  assert.match(screen, /secondsLeft: trip \? offerClock\.secondsLeft\(trip, Date\.now\(\)\) : 0/);
  assert.doesNotMatch(screen, /offerSecondsLeft\(trip, Date\.now\(\)\)/);
  const countdown = read("../hooks/useOfferSecondsLeft.ts");
  assert.match(countdown, /offerClock\.secondsLeft\(/);
  assert.doesNotMatch(countdown, /offerSecondsLeft\(/);
});
