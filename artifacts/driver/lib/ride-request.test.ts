/** A ride request on the ride page: from the list at once, and gone only when a newer answer says so. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getListTripsQueryKey } from "@workspace/api-client-react";
import { LIVE_QUERY_TAG, shouldPersistQuery } from "./query-persist-rules";
import { OfferClock, liveOffer, offerEnded } from "./ride-offer";
import { nextRideRequest, offerShare, newerReadError, type RideRequest } from "./ride-request";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const part = (source: string, from: string, to: string) => {
  const start = source.indexOf(from);
  assert.ok(start >= 0, from);
  const end = source.indexOf(to, start);
  assert.ok(end > start, to);
  return source.slice(start, end);
};

const t0 = Date.parse("2026-12-26T08:00:00.000Z");
const at = (seconds: number) => t0 + seconds * 1000;
const ID = 7;

interface Ride {
  id: number;
  status: string;
  matchedAt: string;
  offerExpiresAt: string;
  offerSecondsLeft?: number | null;
}
/** A request the server made at t0, for 30 s. `left`: what an updated server says with it. */
const ride = (status = "matched", left?: number, id = ID): Ride => ({
  id,
  status,
  matchedAt: new Date(t0).toISOString(),
  offerExpiresAt: new Date(at(30)).toISOString(),
  ...(left === undefined ? {} : { offerSecondsLeft: left }),
});

/** The page over some seconds: what each answer brought, and when. */
function page(tripId = ID) {
  const clock = new OfferClock();
  let own: { trip: Ride | undefined; answeredAt: number } = { trip: undefined, answeredAt: 0 };
  let list: { trips: Ride[] | undefined; answeredAt: number } = { trips: undefined, answeredAt: 0 };
  let request: RideRequest<Ride> | null = null;
  const look = (now: number) => {
    const input = { tripId, own, list, now, clock };
    const next = nextRideRequest(request, input);
    // React may render twice with the same answers.
    assert.deepEqual(nextRideRequest(next, input), next);
    request = next;
    return next;
  };
  return {
    clock,
    look,
    own: (seconds: number, trip: Ride) => {
      own = { trip, answeredAt: at(seconds) };
      return look(at(seconds));
    },
    list: (seconds: number, trips: Ride[]) => {
      list = { trips, answeredAt: at(seconds) };
      return look(at(seconds));
    },
  };
}

test("the request is there at once: from the list, before the page's own answer", () => {
  const p = page();
  const first = p.list(2, [ride("completed", undefined, 3), ride("matched", 28)]);
  assert.equal(first.trip?.id, ID);
  assert.equal(first.answeredAt, at(2));
  assert.equal(first.listed, true);
  assert.equal(p.clock.secondsLeft(first.trip!, at(2), first.answeredAt), 28);
});

test("opened from a tapped message, before any answer: nothing to show yet", () => {
  const p = page();
  assert.equal(p.look(at(1)).trip, undefined);
  // The list has other rides only.
  assert.equal(p.list(2, [ride("completed", undefined, 3)]).trip, undefined);
  const own = p.own(3, ride("matched", 27));
  assert.equal(own.trip?.id, ID);
  assert.equal(own.answeredAt, at(3));
  assert.equal(own.listed, false);
});

test("of two answers the newer one counts, whichever it is", () => {
  const p = page();
  p.list(2, [ride("matched", 28)]);
  assert.equal(p.own(3, ride("matched", 27)).trip?.offerSecondsLeft, 27);
  const newerList = p.list(5, [ride("matched", 25)]);
  assert.equal(newerList.trip?.offerSecondsLeft, 25);
  assert.equal(newerList.answeredAt, at(5));
  // The page's own answer from before stays the older one.
  assert.equal(p.look(at(6)).answeredAt, at(5));
  assert.equal(p.own(8, ride("matched", 22)).answeredAt, at(8));
});

test("a ride that is not a request: the page's own answer is the only truth", () => {
  for (const status of ["accepted", "arrived", "in_progress", "completed", "cancelled"]) {
    // The list was asked for before Accept and came after it.
    const p = page();
    p.list(2, [ride("matched", 28)]);
    p.own(4, ride(status));
    const late = p.list(5, [ride("matched", 25)]);
    assert.equal(late.trip?.status, status);
    assert.equal(late.answeredAt, at(4));
    // Over: no longer in the list of open rides.
    assert.equal(p.list(8, []).gone, false);
    assert.equal(p.list(11, []).trip?.status, status);
    // Never opened from the list.
    const q = page();
    assert.equal(q.list(2, [ride(status)]).trip, undefined, status);
  }
});

test("a list from before the app slept does not bring back a request that is over", () => {
  const p = page();
  p.list(2, [ride("matched", 28)]);
  const later = page();
  const old = { trips: [ride("matched", 28)], answeredAt: at(2) };
  const look = nextRideRequest<Ride>(null, {
    tripId: ID,
    own: { trip: undefined, answeredAt: 0 },
    list: old,
    now: at(60),
    clock: later.clock,
  });
  assert.equal(look.trip, undefined);
  assert.equal(look.listed, false);
});

test("a newer list without the ride, or with another status, takes the request away", () => {
  for (const next of [[], [ride("completed", undefined, 3)], [ride("cancelled")], [ride("expired")], [ride("requested")]]) {
    const p = page();
    p.list(2, [ride("matched", 28)]);
    assert.equal(p.list(5, [ride("matched", 25)]).gone, false);
    const ended = p.list(8, next);
    assert.equal(ended.gone, true, JSON.stringify(next));
    // The page shows the request while it closes, not "Loading trip…".
    assert.equal(ended.trip?.status, "matched");
    assert.equal(p.look(at(9)).gone, true);
  }
});

test("a ride this driver has taken is not an ended request", () => {
  for (const status of ["accepted", "arrived", "in_progress", "completed"]) {
    const p = page();
    p.list(2, [ride("matched", 28)]);
    assert.equal(p.list(5, [ride(status)]).gone, false, status);
  }
});

test("a list that was asked for before the request came ends nothing", () => {
  // Opened from a tapped message; the list was on its way since before the request.
  const p = page();
  p.list(0, []);
  p.own(3, ride("matched", 27));
  assert.equal(p.list(4, []).gone, false);
  assert.equal(p.look(at(5)).gone, false);
  // The next one was asked for after that, so it knows.
  assert.equal(p.list(7, []).gone, true);
  // Or it has the ride, and the one after that ends it.
  const q = page();
  q.list(0, []);
  q.own(3, ride("matched", 27));
  q.list(4, []);
  assert.equal(q.list(7, [ride("matched", 23)]).gone, false);
  assert.equal(q.list(10, []).gone, true);
});

test("an older list ends nothing, and a failed read neither", () => {
  const p = page();
  p.list(2, [ride("matched", 28)]);
  p.own(6, ride("matched", 24));
  // Both came before the page looked again; the page's own answer is the newer one.
  const both = nextRideRequest<Ride>(p.look(at(6)), {
    tripId: ID,
    own: { trip: ride("matched", 24), answeredAt: at(6) },
    list: { trips: [], answeredAt: at(5) },
    now: at(6),
    clock: p.clock,
  });
  assert.equal(both.gone, false);
  // A failed read brings no new answer: the last ones stay as they are.
  const q = page();
  q.list(2, [ride("matched", 28)]);
  assert.equal(q.look(at(20)).gone, false);
  assert.equal(q.look(at(20)).trip?.id, ID);
});

test("only a refusal that is newer than the answer on screen ends the request", () => {
  const refused = (status: number, seconds: number) => ({
    isError: true,
    error: { status },
    errorUpdatedAt: at(seconds),
  });
  assert.equal(newerReadError(refused(403, 6), at(5)), 403);
  assert.equal(newerReadError(refused(404, 5), at(5)), 404);
  // The list has shown the request since.
  assert.equal(newerReadError(refused(403, 4), at(5)), null);
  // Before any answer: a request tapped late has ended.
  assert.equal(newerReadError(refused(403, 4), 0), 403);
  assert.equal(newerReadError({ isError: false, error: null, errorUpdatedAt: 0 }, at(5)), null);
  // No signal has no status.
  assert.equal(newerReadError({ isError: true, error: new TypeError("Network request failed"), errorUpdatedAt: at(6) }, at(5)), null);
  for (const status of [500, 503]) {
    const readErrorStatus = newerReadError(refused(status, 6), at(5));
    assert.equal(offerEnded({ wasOffer: true, status: "matched", secondsLeft: 20, readErrorStatus }), false);
  }
});

test("another ride on the same page starts from nothing", () => {
  const p = page();
  p.list(2, [ride("matched", 28)]);
  p.list(5, []);
  const other = nextRideRequest<Ride>(p.look(at(5)), {
    tripId: 8,
    own: { trip: undefined, answeredAt: 0 },
    list: { trips: [ride("matched", 29, 8)], answeredAt: at(6) },
    now: at(6),
    clock: p.clock,
  });
  assert.equal(other.gone, false);
  assert.equal(other.trip?.id, 8);
});

test("the next request that came with the end of this one: it opens over this page", () => {
  const p = page();
  assert.equal(p.list(2, [ride("matched", 28)]).next, false);
  const ended = p.list(5, [ride("matched", 25, 8)]);
  assert.equal(ended.gone, true);
  assert.equal(ended.next, true);
  // Over, taken, or not a request: nothing opens.
  assert.equal(p.look(at(40)).next, false);
  for (const other of [ride("accepted", undefined, 8), ride("completed", undefined, 8), ride("cancelled", undefined, 8)]) {
    assert.equal(p.list(8, [other]).next, false, other.status);
  }
});

test("a wrong start never closes a live request: an answer that is 5 s old, and a phone clock 10 minutes off", () => {
  for (const skew of [0, 10 * 60, -10 * 60]) {
    // An updated server says how many seconds are left; they count from its answer.
    const clock = new OfferClock();
    const list = { trips: [ride("matched", 28)], answeredAt: at(2 + skew) };
    // The watcher saw it first and opened the page.
    assert.equal(liveOffer(list.trips, at(2 + skew), clock, list.answeredAt)?.id, ID);
    const now = at(7 + skew);
    const own = { trip: undefined, answeredAt: 0 };
    const shown = nextRideRequest<Ride>(null, { tripId: ID, own, list, now, clock });
    assert.equal(shown.trip?.id, ID, `${skew}`);
    const secondsLeft = clock.secondsLeft(shown.trip!, now, shown.answeredAt);
    assert.equal(secondsLeft, 23, `${skew}`);
    assert.equal(offerEnded({ wasOffer: true, status: shown.trip!.status, secondsLeft, readErrorStatus: null }), false);
    // It ends when its own time is over.
    assert.equal(clock.secondsLeft(shown.trip!, at(30 + skew), shown.answeredAt), 0);
  }
});

test("the same on a server that does not say the seconds left", () => {
  // 7 of the 30 s are over. By the date alone a fast clock would have ended it, and a slow one would give it minutes.
  for (const [skew, left] of [
    [0, 23],
    [10 * 60, 20],
    [-10 * 60, 25],
  ]) {
    const clock = new OfferClock();
    const list = { trips: [ride()], answeredAt: at(2 + skew) };
    assert.equal(liveOffer(list.trips, at(2 + skew), clock, list.answeredAt)?.id, ID);
    const now = at(7 + skew);
    const shown = nextRideRequest<Ride>(null, {
      tripId: ID,
      own: { trip: undefined, answeredAt: 0 },
      list,
      now,
      clock,
    });
    const secondsLeft = clock.secondsLeft(shown.trip!, now, shown.answeredAt);
    assert.equal(secondsLeft, left, `${skew}`);
    assert.equal(offerEnded({ wasOffer: true, status: "matched", secondsLeft, readErrorStatus: null }), false);
  }
});

test("the second answer moves the seconds by nothing but its own way to the phone", () => {
  const p = page();
  const first = p.list(2, [ride("matched", 28)]);
  assert.equal(p.clock.secondsLeft(first.trip!, at(3), first.answeredAt), 27);
  // Asked at 2, on its way until 6: "28" is older than it looks.
  const second = p.own(6, ride("matched", 28));
  assert.equal(second.answeredAt, at(6));
  assert.equal(p.clock.secondsLeft(second.trip!, at(6), second.answeredAt), 24);
});

test("the ring: the part of the time that is left", () => {
  assert.equal(offerShare(ride(), 30), 1);
  assert.equal(offerShare(ride(), 15), 0.5);
  assert.equal(offerShare(ride(), 0), 0);
  // At a terminal a request lasts 20 s.
  const short = { ...ride(), offerExpiresAt: new Date(at(20)).toISOString() };
  assert.equal(offerShare(short, 15), 0.75);
  // An old server without the two times: 30 s. Never more than a whole ring.
  assert.equal(offerShare({ matchedAt: null, offerExpiresAt: null }, 15), 0.5);
  assert.equal(offerShare({ matchedAt: ride().matchedAt, offerExpiresAt: null }, 45), 1);
  assert.equal(offerShare({ matchedAt: ride().offerExpiresAt, offerExpiresAt: ride().matchedAt }, 15), 0.5);
});

test("the list counts as read since the app started: it is neither saved on the phone nor taken from it", () => {
  const watcher = read("../components/RideOfferWatcher.tsx");
  assert.match(watcher, /offerTripsQueryKey = \(\) => \[\.\.\.getListTripsQueryKey\(OFFER_TRIPS_PARAMS\), LIVE_QUERY_TAG\];/);
  // Also with rides in it that may be kept elsewhere.
  for (const trips of [[], [ride("accepted")], [ride("completed")], [ride()]]) {
    const saved = {
      queryKey: [...getListTripsQueryKey({ limit: 10 }), LIVE_QUERY_TAG],
      state: { status: "success", data: { trips } },
    };
    assert.equal(shouldPersistQuery(saved), false);
  }
  assert.match(read("../app/_layout.tsx"), /shouldDehydrateQuery: shouldPersistQuery,/);
  assert.match(
    read("./query-persist.ts"),
    /const queries = saved\.clientState\.queries\.filter\(\(query\) => shouldPersistQuery\(query\)\);/,
  );
});

test("wiring: the page looks at the watcher's list and never asks for it", () => {
  const hook = read("../hooks/useRideRequest.ts");
  assert.match(hook, /useListTrips\(OFFER_TRIPS_PARAMS, \{\s*query: \{ queryKey: offerTripsQueryKey\(\), enabled: false \},\s*\}\)/);
  assert.doesNotMatch(hook, /refetch/);
  assert.match(hook, /answeredAt: list\.dataUpdatedAt/);
  const screen = read("../app/trip/[id].tsx");
  assert.match(screen, /useRideRequest\(tripId, \{ trip: data\?\.trip, answeredAt: tripQuery\.dataUpdatedAt \}\)/);
  assert.doesNotMatch(screen, /useListTrips/);
  // "Loading trip…" only when neither answer has the ride.
  assert.match(screen, /\n  if \(!trip\) \{/);
  // Without its own answer the page keeps asking for it, or a taken ride would never show.
  assert.match(screen, /const status = live\?\.status \?\? \(wasOffer \? "matched" : undefined\);/);
});

test("wiring: both answers need a request read since the app started, and one end tells the driver once", () => {
  const screen = read("../app/trip/[id].tsx");
  assert.match(
    screen,
    /const offerFresh = trip\?\.status === "matched" && \(request\.listed \|\| sessionTrip\?\.status === "matched"\);/,
  );
  assert.match(part(screen, "const onAccept =", "const onDecline ="), /if \(!offerFresh \|\|/);
  assert.match(part(screen, "const onDecline =", "declineTrip.mutate("), /if \(!offerFresh\) return;/);
  assert.match(screen, /canAnswer=\{offerFresh\}/);
  const panel = read("../components/RideOfferPanel.tsx");
  assert.match(part(panel, 'title="Accept ride"', "/>"), /disabled=\{!canAnswer \|\| declining\}/);
  assert.match(part(panel, 'title="Decline"', "/>"), /disabled=\{!canAnswer \|\| accepting \|\| declining\}/);
  // The list can end it as well, also while the answer to Accept is awaited.
  const effect = part(screen, "const ended = offerEnded(", "[wasOffer, trip?.status");
  assert.match(effect, /if \(ended \|\| request\.gone\) closeEndedOffer\(/);
  assert.match(part(screen, "const sendAccept =", "const onAccept ="), /if \(ended \|\| requestGone\.current\) \{\s*closeEndedOffer\(\);/);
});

test("wiring: the ring starts with the first look and not again with the second answer", () => {
  const screen = read("../app/trip/[id].tsx");
  // One yes or no for the whole time of the request: neither answer changes it.
  assert.match(screen, /const buzzing = offerFresh && offerSeconds > 0 && screenVisible;/);
  const effects = part(screen, "const buzzing =", "// The passenger did not take the new fare");
  assert.deepEqual([...effects.matchAll(/\n  \}, \[([^\]]*)\]\);/g)].map((m) => m[1]), ["buzzing", "buzzing, tripId"]);
  // The seconds never fall to 0 between two answers.
  const countdown = read("../hooks/useOfferSecondsLeft.ts");
  assert.match(countdown, /if \(status !== "matched"\) \{\s*setSeconds\(0\);/);
});
