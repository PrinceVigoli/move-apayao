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
  OFFER_VIBRATION_PATTERN,
  OfferAutoOpen,
  isOfferGoneError,
  liveOffer,
  offerEnded,
  offerPath,
  receivesRideOffers,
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
  const trips = [offer(1, 30_000, "completed"), offer(2, 5_000), offer(3)];
  assert.equal(liveOffer(trips, t0)?.id, 2);
  // Trip 2's countdown ran out (a list kept from before): trip 3 is the offer.
  assert.equal(liveOffer(trips, t0 + 6_000)?.id, 3);
  assert.equal(liveOffer(trips, t0 + 31_000), undefined);
  assert.equal(liveOffer(undefined, t0), undefined);
  assert.equal(liveOffer([offer(4, 30_000, "accepted")], t0), undefined);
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
  // Home shares the same query and poll, and keeps its offer card.
  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /queryKey: offerTripsQueryKey\(\)/);
  assert.match(home, /refetchInterval: isOnline \? OFFER_POLL_MS : false/);
  assert.match(home, /"New ride request"/);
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
