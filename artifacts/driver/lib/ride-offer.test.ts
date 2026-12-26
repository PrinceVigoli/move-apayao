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
  overTripPollMs,
  receivesRideOffers,
  resetTripScreen,
  retryTripRead,
  tripPushTap,
  tripReadFailure,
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

test("a trip that was never read: refused means the request has ended, all else is the signal", () => {
  assert.equal(tripReadFailure(403), "ended");
  assert.equal(tripReadFailure(404), "ended");
  for (const status of [500, 503, 429, 401, null]) assert.equal(tripReadFailure(status), "signal", String(status));
  // A refusal does not change: told at once. The rest is tried 3 times more, as every query.
  assert.equal(retryTripRead(0, { status: 403 }), false);
  assert.equal(retryTripRead(0, { status: 404 }), false);
  for (const error of [{ status: 500 }, new TypeError("Network request failed"), null]) {
    assert.deepEqual([0, 1, 2, 3].map((failures) => retryTripRead(failures, error)), [true, true, true, false]);
  }
});

test("a ride that is over is asked for again only after a read that failed for a reason that can pass", () => {
  const data = { trip: { status: "completed" } };
  for (const error of [new TypeError("Network request failed"), { status: 500 }, { status: 503 }]) {
    assert.equal(overTripPollMs({ data, status: "error", error }), 5_000);
  }
  for (const status of [403, 404]) assert.equal(overTripPollMs({ data, status: "error", error: { status } }), false);
  assert.equal(overTripPollMs({ data, status: "success", error: null }), false);
  // Nothing to show yet: "Couldn't load this trip" stays, with its button, and does not turn into "Loading trip…".
  assert.equal(overTripPollMs({ data: undefined, status: "error", error: new TypeError("Network request failed") }), false);
  assert.equal(overTripPollMs({ data: undefined, status: "pending", error: null }), false);

  const screen = read("../app/trip/[id].tsx");
  const poll = screen.slice(screen.indexOf("refetchInterval: (query) => {"), screen.indexOf("const { data, isLoading, isError } = tripQuery;"));
  assert.match(poll, /if \(leaving\) return false;/);
  assert.match(poll, /\? fareConfirmPollMs\(live\)\s*: overTripPollMs\(query\.state\);/);
});

test("wiring: a late tap on the notification says the request has ended, with one way on: Home", () => {
  const screen = read("../app/trip/[id].tsx");
  assert.match(screen, /retry: retryTripRead/);
  const noTrip = screen.slice(screen.indexOf("if (!trip) {"), screen.indexOf('title="Loading trip…"'));
  const ended = noTrip.slice(noTrip.indexOf('tripReadFailure(readErrorStatus) === "ended"'), noTrip.indexOf("Couldn't load this trip."));
  assert.match(ended, /title=\{OFFER_ENDED_TITLE\}/);
  assert.match(ended, /body=\{OFFER_ENDED_MESSAGE\}/);
  assert.match(ended, /router\.dismissTo\("\/"\)/);
  assert.doesNotMatch(ended, /signal|Try again|secondaryAction/);
});

test("the ended message is plain words", () => {
  assert.equal(OFFER_ENDED_MESSAGE, "This ride request has ended. Wait for the next one.");
});

test("wiring: the tabs layout mounts the watcher for the C-trike build only", () => {
  const layout = read("../app/(tabs)/_layout.tsx");
  assert.match(layout, /\{receivesRideOffers\(APP_VARIANT\) && <RideOfferWatcher \/>\}/);
  const watcher = read("../components/RideOfferWatcher.tsx");
  assert.match(watcher, /refetchInterval: \(query\) => offerPollMs\(query\.state\.data\?\.trips, pathname\)/);
  assert.match(watcher, /offerAutoOpen\.take\(/);
  assert.match(watcher, /router\.push\(offerPath\(offerId\)/);
  assert.match(watcher, /LIVE_QUERY_TAG/);
  // Home reads the same list without asking, and shows a request the driver backed out of.
  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /queryKey: offerTripsQueryKey\(\)/);
  assert.match(home, /queryKey: offerTripsQueryKey\(\), enabled: false/);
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

test("the server's own seconds left: right when the app opens late, whatever the phone's clock says", () => {
  // First seen 15 s into a 30 s offer (from the ringing push).
  for (const skew of [0, 60_000, -60_000]) {
    const clock = new OfferClock();
    const answered = t0 + 15_000 + skew;
    const trip = { ...offer(7), offerSecondsLeft: 15 };
    assert.equal(clock.secondsLeft(trip, answered, answered), 15, `clock ${skew} ms off`);
    assert.equal(clock.secondsLeft(trip, answered + 10_000, answered), 5);
    assert.equal(clock.secondsLeft(trip, answered + 15_000, answered), 0);
  }
});

test("the seconds left count from when the answer came, not from when a screen shows it", () => {
  const clock = new OfferClock();
  const trip = { ...offer(8), offerSecondsLeft: 20 };
  // The list was read 3 s before the offer screen opened.
  assert.equal(clock.secondsLeft(trip, t0 + 13_000, t0 + 10_000), 17);
  assert.equal(liveOffer([trip], t0 + 29_000, clock, t0 + 10_000)?.id, 8);
  assert.equal(liveOffer([trip], t0 + 30_000, clock, t0 + 10_000), undefined);
});

test("the earliest end counts: a slow answer never gives an offer more time", () => {
  const clock = new OfferClock();
  const trip = offer(9);
  assert.equal(clock.secondsLeft({ ...trip, offerSecondsLeft: 20 }, t0, t0), 20);
  // This answer took 4 s on its way.
  assert.equal(clock.secondsLeft({ ...trip, offerSecondsLeft: 19 }, t0 + 5_000, t0 + 5_000), 15);
  assert.equal(clock.secondsLeft({ ...trip, offerSecondsLeft: 10 }, t0 + 8_000, t0 + 8_000), 10);
  // Offered again: a new offer with its own time.
  const again = { ...trip, matchedAt: new Date(t0 + 60_000).toISOString(), offerSecondsLeft: 30 };
  assert.equal(clock.secondsLeft(again, t0 + 60_000, t0 + 60_000), 30);
  // Over on the server: it does not open.
  const over = { ...offer(10), offerSecondsLeft: 0 };
  assert.equal(liveOffer([over], t0 + 1_000, new OfferClock(), t0 + 1_000), undefined);
});

test("a server without the seconds left: counted on the phone, as before", () => {
  for (const trip of [offer(11, 20_000), { ...offer(11, 20_000), offerSecondsLeft: null }]) {
    const clock = new OfferClock();
    assert.equal(clock.secondsLeft(trip, t0 + 2_000, t0 + 2_000), 18);
    assert.equal(clock.secondsLeft(trip, t0 + 12_000, t0 + 11_000), 8);
  }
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
  assert.match(screen, /secondsLeft: trip \? offerClock\.secondsLeft\(trip, Date\.now\(\), answeredAt\) : 0/);
  assert.doesNotMatch(screen, /offerSecondsLeft\(trip, Date\.now\(\)\)/);
  const countdown = read("../hooks/useOfferSecondsLeft.ts");
  assert.match(countdown, /offerClock\.secondsLeft\(/);
  // Every place that counts says when the answer it counts from came.
  assert.match(screen, /useRideRequest\(tripId, \{ trip: data\?\.trip, answeredAt: tripQuery\.dataUpdatedAt \}\);/);
  assert.match(screen, /const \{ trip, answeredAt \} = request;/);
  assert.match(screen, /useOfferSecondsLeft\(trip, answeredAt\)/);
  assert.doesNotMatch(screen, /offerClock\.secondsLeft\(trip, Date\.now\(\)\)/);
  assert.match(read("../app/(tabs)/index.tsx"), /useOfferSecondsLeft\(incoming, dataUpdatedAt\)/);
  assert.match(read("../components/RideOfferWatcher.tsx"), /liveOffer\(data\?\.trips, Date\.now\(\), offerClock, dataUpdatedAt\)/);
  assert.doesNotMatch(countdown, /offerSecondsLeft\(/);
});
