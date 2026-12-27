import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { EtrikeWait, FixedLoopReservation, Trip } from "@workspace/api-client-react";
import { ACTIVE_RIDE_POLL_MS, activeRideCards, moreRidesText, openRides, rideBegan, rideOver, ridesFailed, ridesSaved } from "./active-ride";

// 08:00 in Manila on 24 December 2026.
const NOW = Date.parse("2026-12-24T00:00:00.000Z");
const inMin = (min: number) => new Date(NOW + min * 60_000).toISOString();

const trip = (over: Partial<Trip> = {}): Trip => ({
  id: 7, passengerId: "p", pickupLat: 18.2, pickupLon: 121.3, dropoffLat: 18.3, dropoffLon: 121.4,
  dropoffAddress: "Luna Public Market", requestedClass: "ctrike", status: "requested", fareAmount: 67,
  createdAt: inMin(-3), ...over,
});
const wait = (over: Partial<EtrikeWait> = {}): EtrikeWait => ({
  id: 3, routeId: 12, stopId: 4, status: "waiting", createdAt: inMin(-8), expiresAt: inMin(12), endedAt: null, endedReason: null, ...over,
});
const run = (over: Partial<FixedLoopReservation["run"]> = {}): FixedLoopReservation["run"] => ({
  id: 1, serviceDate: "2026-12-24", direction: "to_asc", unitLabel: "E-jeep 1", departureAt: inMin(30), arrivalAt: inMin(90),
  stops: [], status: "scheduled", currentStopIndex: 0, bookingOpen: true, ...over,
});
const ticket = (id: number, over: Partial<FixedLoopReservation> = {}): FixedLoopReservation => ({
  id, reference: `PL-${id}`, run: run(), pickupIndex: 0, dropoffIndex: 3, pickupName: "Pudtol Market", dropoffName: "ASC Luna",
  seats: [4], standing: [], status: "confirmed", source: "app", createdAt: inMin(-60), ...over,
});
const cards = (i: Partial<Parameters<typeof activeRideCards>[0]>) => activeRideCards({ nowMs: NOW, saved: false, ticketsKnown: true, ...i });

describe("order", () => {
  it("trip, wait, boarded ticket, then confirmed tickets by departure", () => {
    const out = cards({
      reservations: [
        ticket(21, { run: run({ departureAt: inMin(600), arrivalAt: inMin(660) }) }),
        ticket(22),
        ticket(23, { status: "boarded", run: run({ status: "on_route", departureAt: inMin(-10) }) }),
      ],
      wait: wait(),
      trips: [trip()],
    });
    assert.deepEqual(out.map((c) => `${c.kind} ${c.id}`), ["trip 7", "wait 3", "ticket 23", "ticket 22", "ticket 21"]);
    assert.deepEqual(out.map((c) => c.href), ["/trip/7", "/etrike/12", "/reservation/23", "/reservation/22", "/reservation/21"]);
  });

  it("says in which of them the passenger is: not while one is still looked for or waited for", () => {
    const riding = (i: Partial<Parameters<typeof activeRideCards>[0]>) => cards(i).map((c) => c.riding);
    for (const status of ["accepted", "arrived", "in_progress"] as const) assert.deepEqual(riding({ trips: [trip({ status })] }), [true], status);
    assert.deepEqual(riding({ trips: [trip()] }), [false]);
    assert.deepEqual(riding({ trips: [trip({ status: "requested", offerPending: true } as Partial<Trip>)] }), [false]);
    assert.deepEqual(riding({ trips: [trip({ status: "matched", driverId: "d" } as Partial<Trip>)] }), [false]);
    assert.deepEqual(riding({ wait: wait() }), [false]);
    // "Right now" too, but the e-jeep has not come yet.
    assert.deepEqual(riding({ reservations: [ticket(1), ticket(2, { run: run({ status: "on_route" }) })] }), [false, false]);
    assert.deepEqual(riding({ reservations: [ticket(1, { status: "boarded", run: run({ status: "on_route" }) })] }), [true]);
  });

  it("nothing active, or nothing loaded yet: no cards", () => {
    assert.deepEqual(cards({}), []);
    assert.deepEqual(cards({ trips: [], wait: null, reservations: [] }), []);
  });
});

describe("ended rides are absent, whatever the server sends", () => {
  it("trips", () => {
    assert.deepEqual(cards({ trips: [trip({ status: "completed" }), trip({ status: "cancelled" })] }), []);
  });
  it("waits", () => {
    for (const status of ["served", "expired", "cancelled"] as const) assert.deepEqual(cards({ wait: wait({ status }) }), []);
  });
  it("tickets: an old server ignores ?active=true and sends every one", () => {
    assert.deepEqual(
      cards({
        reservations: [
          ticket(1, { status: "completed" }),
          ticket(2, { status: "cancelled" }),
          ticket(3, { status: "no_show" }),
          ticket(4, { run: run({ status: "completed" }) }),
          ticket(5, { status: "boarded", run: run({ status: "cancelled" }) }),
        ],
      }),
      [],
    );
  });
});

describe("trip words", () => {
  const one = (over: Partial<Trip>, driverName?: string | null) => cards({ trips: [trip(over)], driverName })[0]!;

  it("looking for a driver", () => {
    const c = one({});
    assert.equal(c.title, "Finding a c-trike…");
    assert.equal(c.detail, "To Luna Public Market");
    assert.equal(c.heading, "Right now");
  });

  it("while a driver is asked, no name is shown even when one is given", () => {
    for (const over of [{ status: "requested", offerPending: true }, { status: "matched", driverId: "d" }] as Partial<Trip>[]) {
      const c = one(over, "Ramon Cruz");
      assert.equal(c.title, "Waiting for a driver to accept…");
      assert.equal(JSON.stringify(c).includes("Ramon"), false);
    }
  });

  it("on the way, here, riding", () => {
    assert.equal(one({ status: "accepted" }, "Ramon Cruz").title, "Ramon is on the way");
    assert.equal(one({ status: "accepted" }).title, "Your driver is on the way");
    assert.equal(one({ status: "accepted" }, "  ").title, "Your driver is on the way");
    assert.equal(one({ status: "arrived" }).title, "Your c-trike is here");
    assert.equal(one({ status: "arrived" }).detail, "Check the plate and colour, then get in.");
    assert.equal(one({ status: "in_progress" }).title, "On the way to Luna Public Market");
    assert.equal(one({ status: "in_progress" }).detail, "Pay the driver in cash.");
  });

  it("a trip with no saved address still reads well", () => {
    assert.equal(one({ dropoffAddress: null }).detail, "To your destination");
    assert.equal(one({ dropoffAddress: "8F5G+2X, Luna Public Market" }).detail, "To Luna Public Market", "no plus code");
    assert.equal(one({ dropoffAddress: " ", status: "in_progress" }).title, "On the way to your destination");
  });
});

describe("wait words", () => {
  const words = (over: Partial<EtrikeWait> = {}) => {
    const { title, detail, ends } = cards({ wait: wait(over) })[0]!;
    return [title, detail, ends];
  };

  it("says when the wait ends on its own line, and the spot when there is one", () => {
    const title = "You are waiting for an e-trike";
    assert.deepEqual(words({ spot: { lat: 1, lon: 1, label: "Between A and B" } }), [title, "Between A and B", "Your wait ends in 12 min"]);
    // An old server sends no spot field; a stop wait sends null.
    assert.deepEqual(words(), [title, null, "Your wait ends in 12 min"]);
    assert.deepEqual(words({ spot: null }), [title, null, "Your wait ends in 12 min"]);
  });

  it("just started, with the phone's clock a little behind: not more than the wait is long", () => {
    const at = (min: number) => new Date(NOW + 4_000 + min * 60_000).toISOString();
    assert.equal(words({ createdAt: at(0), expiresAt: at(20) })[2], "Your wait ends in 20 min");
  });

  it("the card never cuts that line off, and reads it aloud", () => {
    const card = readFileSync(new URL("../components/ActiveRideCard.tsx", import.meta.url), "utf8");
    assert.match(card, /<AppText variant="bodySm" tone="muted">\s*\{card\.ends\}\s*<\/AppText>/);
    assert.match(card, /accessibilityLabel=\{\[heading, card\.title, card\.detail, card\.ends\]\.filter\(Boolean\)\.join\("\. "\)\}/);
  });

  it("a saved wait whose time is over is dropped; online the server decides", () => {
    const over = wait({ expiresAt: inMin(-1) });
    assert.deepEqual(cards({ wait: over, saved: true }), []);
    assert.equal(cards({ wait: over }).length, 1);
  });
});

describe("ticket words", () => {
  const one = (over: Partial<FixedLoopReservation>) => cards({ reservations: [ticket(9, over)] })[0]!;

  it("Right now from 60 minutes before departure, Coming up before that", () => {
    const at = (min: number) => one({ run: run({ departureAt: inMin(min), arrivalAt: inMin(min + 60) }) }).heading;
    assert.equal(at(61), "Coming up");
    assert.equal(at(60), "Right now");
    assert.equal(at(-5), "Right now");
    for (const status of ["boarding", "on_route"] as const) {
      assert.equal(one({ run: run({ status, departureAt: inMin(90) }) }).heading, "Right now", status);
    }
  });

  it("more than 20 minutes late and not started: it says so, and is not Right now", () => {
    const at = (min: number, over: Partial<FixedLoopReservation> = {}) =>
      one({ run: run({ departureAt: inMin(min), arrivalAt: inMin(min + 60), pickupOpen: min >= -20 }), ...over });
    assert.equal(at(-20).heading, "Right now");
    // The phone's clock is 40 minutes ahead; the server says it can still come.
    assert.equal(one({ run: run({ departureAt: inMin(-40), arrivalAt: inMin(20), pickupOpen: true }) }).heading, "Right now");
    const late = at(-20 - 1 / 60);
    assert.deepEqual([late.heading, late.title, late.detail], ["Late", "The 7:39 AM e-jeep did not leave on time.", "It may not come."]);
    assert.equal(late.href, "/reservation/9");
    // It started after all, or they are on board.
    assert.equal(one({ run: run({ status: "boarding", departureAt: inMin(-40) }) }).heading, "Right now");
    assert.equal(at(-40, { status: "boarded" }).title, "You are on the e-jeep to Luna");
  });

  it("without an answer of now the phone cannot know whether it left: the plain plan", () => {
    const late = ticket(9, { run: run({ departureAt: inMin(-40), arrivalAt: inMin(20) }) });
    for (const saved of [true, false]) {
      const c = cards({ saved, ticketsKnown: false, reservations: [late] })[0]!;
      assert.deepEqual([c.heading, c.title, c.detail], ["Planned", "E-jeep to Luna · 7:20 AM", "Get on: Pudtol Market"]);
    }
  });

  it("a trip of an earlier day is over, though an old server still sends its ticket", () => {
    const of = (serviceDate: string, over: Partial<FixedLoopReservation> = {}) =>
      ticket(9, { run: run({ serviceDate, departureAt: `${serviceDate}T00:30:00.000Z`, arrivalAt: `${serviceDate}T01:30:00.000Z` }), ...over });
    for (const ticketsKnown of [true, false]) {
      assert.deepEqual(cards({ ticketsKnown, reservations: [of("2026-12-23"), of("2026-12-23", { status: "boarded" })] }), []);
      assert.equal(cards({ ticketsKnown, reservations: [of("2026-12-24"), of("2026-12-25")] }).length, 2);
    }
    // The day in Manila: at 00:30 there it is still the day before in UTC.
    const atNight = Date.parse("2026-12-23T16:30:00.000Z");
    assert.equal(cards({ nowMs: atNight, reservations: [of("2026-12-24")] }).length, 1);
    assert.deepEqual(cards({ nowMs: atNight, reservations: [of("2026-12-23")] }), []);
  });

  it("a trip that did not leave comes after the other open tickets", () => {
    const reservations = [
      ticket(1, { run: run({ departureAt: inMin(-40) }) }),
      ticket(2, { run: run({ departureAt: inMin(500) }) }),
      ticket(3, { run: run({ departureAt: inMin(-5) }) }),
      ticket(4, { status: "boarded", run: run({ status: "on_route", departureAt: inMin(-50) }) }),
    ];
    for (const ticketsKnown of [true, false]) {
      assert.deepEqual(cards({ reservations, ticketsKnown }).map((c) => c.id), [4, 3, 2, 1]);
    }
  });

  it("says when it leaves, on which day, and where to get on", () => {
    const c = one({});
    assert.equal(c.title, "E-jeep to Luna · 8:30 AM");
    assert.equal(c.detail, "Get on: Pudtol Market");
    const day = (iso: string) => one({ run: run({ direction: "to_pudtol", departureAt: iso, arrivalAt: iso }) }).title;
    assert.equal(day("2026-12-24T23:30:00.000Z"), "E-jeep to Pudtol · Tomorrow, 7:30 AM");
    assert.match(day("2026-12-26T23:30:00.000Z"), /^E-jeep to Pudtol · Sun, .*27.*, 7:30 AM$/);
  });

  it("uses the chosen place when the server sends one", () => {
    const spot = { kind: "spot" as const, lat: 1, lon: 1, label: "Between A and B", segment: 0 };
    assert.equal(one({ pickup: spot }).detail, "Get on: Between A and B");
  });

  it("boarding, on the road, and on board", () => {
    assert.equal(one({ run: run({ status: "boarding" }) }).title, "E-jeep to Luna · boarding now");
    assert.equal(one({ run: run({ status: "on_route" }) }).title, "E-jeep to Luna · on the road");
    const aboard = { status: "boarded" as const, run: run({ status: "on_route" as const }) };
    assert.equal(one(aboard).title, "You are on the e-jeep to Luna");
    assert.equal(one(aboard).detail, "Get off: ASC Luna");
    const tell = { kind: "tell_driver" as const, lat: null, lon: null, label: "Anywhere (passenger tells the driver)", segment: null };
    assert.equal(one({ ...aboard, dropoff: tell }).detail, "Tell the driver where to get off.");
  });

  it("a saved ticket is dropped an hour after the e-jeep should have arrived; online the server decides", () => {
    const at = (min: number, saved: boolean) =>
      cards({ saved, reservations: [ticket(9, { run: run({ departureAt: inMin(min - 60), arrivalAt: inMin(min) }) })] }).length;
    assert.equal(at(-59, true), 1);
    assert.equal(at(-61, true), 0);
    assert.equal(at(-61, false), 1);
  });
});

describe("no signal and failed loads", () => {
  const lost = new TypeError("Network request failed");
  const good = { data: {}, error: null, failureReason: null, errorUpdateCount: 0 };

  it("saved: the phone is offline, or a request got no answer", () => {
    assert.equal(ridesSaved(false, [good, good]), false);
    assert.equal(ridesSaved(true, [good]), true);
    assert.equal(ridesSaved(false, [good, { ...good, failureReason: lost }]), true);
    assert.equal(ridesSaved(false, [{ ...good, error: { status: 500 }, failureReason: { status: 500 } }]), false);
  });

  it("stays saved while the next try is on its way", () => {
    // React Query clears failureReason when a new try starts, but keeps error.
    assert.equal(ridesSaved(false, [{ ...good, error: lost, failureReason: null }]), true);
  });

  it("failed: a list never loaded, so an active ride could be missing", () => {
    const never = { ...good, data: undefined };
    assert.equal(ridesFailed(false, [good, never]), false, "still loading");
    assert.equal(ridesFailed(false, [good, { ...never, errorUpdateCount: 1 }]), true);
    assert.equal(ridesFailed(true, [{ ...never, errorUpdateCount: 1 }]), false, "the No signal bar says it");
    assert.equal(ridesFailed(false, [{ ...good, errorUpdateCount: 3 }]), false, "there is data to show");
  });
});

describe("more rides", () => {
  it("the line under the first card", () => {
    assert.equal(moreRidesText(0), null);
    assert.equal(moreRidesText(1), "+1 more");
    assert.equal(moreRidesText(3), "+3 more");
  });
});

describe("a ride that is over is noticed while the page stays open", () => {
  const boarded = ticket(23, { status: "boarded" });
  const riding = trip({ status: "in_progress" });
  const over = (before: Parameters<typeof openRides>[0], now: Parameters<typeof openRides>[0]) => rideOver(openRides(before), openRides(now));

  it("the e-jeep ticket on board left the list", () => {
    assert.equal(over({ reservations: [boarded, ticket(24)] }, { reservations: [ticket(24)] }), true);
    assert.equal(over({ reservations: [boarded] }, { reservations: [] }), true);
    // An old server ignores ?active=true and keeps sending it.
    assert.equal(over({ reservations: [boarded] }, { reservations: [ticket(23, { status: "completed" })] }), true);
  });

  it("the c-trike trip under way is completed, or pushed out of the last five", () => {
    assert.equal(over({ trips: [riding] }, { trips: [trip({ status: "completed" })] }), true);
    assert.equal(over({ trips: [riding] }, { trips: [trip({ id: 8 })] }), true);
  });

  it("also when the page was hidden and never saw the passenger get on", () => {
    assert.equal(over({ reservations: [ticket(23)] }, { reservations: [] }), true);
    assert.equal(over({ trips: [trip({ status: "accepted" })] }, { trips: [trip({ status: "completed" })] }), true);
  });

  it("nothing is over: the ride goes on, a new one came, or there is no answer", () => {
    assert.equal(over({ reservations: [ticket(23)] }, { reservations: [boarded] }), false);
    assert.equal(over({ trips: [trip({ status: "arrived" })] }, { trips: [riding] }), false);
    assert.equal(over({ trips: [], reservations: [] }, { trips: [riding], reservations: [boarded] }), false);
    assert.equal(over({ trips: [riding], reservations: [boarded] }, {}), false);
    assert.equal(over({}, { trips: [trip({ status: "completed" })], reservations: [] }), false);
  });
});

describe("a ride that begins is noticed while Home stays open", () => {
  const riding = trip({ status: "in_progress" });
  const began = (before: Parameters<typeof openRides>[0], now: Parameters<typeof openRides>[0]) => rideBegan(openRides(before), openRides(now));

  it("a c-trike booked, an e-trike waited for, an e-jeep ticket", () => {
    assert.equal(began({ trips: [] }, { trips: [trip()] }), true);
    assert.equal(began({ wait: null }, { wait: wait() }), true);
    assert.equal(began({ reservations: [] }, { reservations: [ticket(23)] }), true);
    // Beside a ride that is on already, or after one that ended.
    assert.equal(began({ reservations: [ticket(23)] }, { reservations: [ticket(24), ticket(23)] }), true);
    assert.equal(began({ trips: [trip({ status: "cancelled" })] }, { trips: [trip({ id: 8 }), trip({ status: "cancelled" })] }), true);
    assert.equal(began({ wait: wait({ status: "expired" }) }, { wait: wait({ id: 4 }) }), true);
  });

  it("not when nothing was booked, and not again while the ride goes on or ends", () => {
    assert.equal(began({ trips: [], wait: null, reservations: [] }, { trips: [], wait: null, reservations: [] }), false);
    assert.equal(began({ trips: [trip()] }, { trips: [trip({ status: "accepted" })] }), false);
    assert.equal(began({ trips: [riding] }, { trips: [trip({ status: "completed" })] }), false);
    assert.equal(began({ wait: wait() }, { wait: wait({ status: "served" }) }), false);
    assert.equal(began({ reservations: [ticket(23), ticket(24)] }, { reservations: [ticket(24, { status: "boarded" })] }), false);
  });

  it("not when the first answer comes: that ride was there before", () => {
    assert.equal(began({}, { trips: [riding], wait: wait(), reservations: [ticket(23)] }), false);
    // The other lists are known already.
    assert.equal(began({ trips: [], reservations: [] }, { trips: [], wait: wait(), reservations: [] }), false);
    assert.equal(began({ trips: [riding] }, {}), false);
  });
});

// Source checks: the hook and the card need React Native.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("wiring", () => {
  const hook = read("../hooks/useActiveRide.ts");
  const card = read("../components/ActiveRideCard.tsx");

  it("asks for the three lists every 15 s, only while the screen is visible", () => {
    assert.equal(ACTIVE_RIDE_POLL_MS, 15_000);
    assert.match(hook, /useListTrips\(\s*\{ limit: 5 \}/);
    assert.match(hook, /useGetCurrentEtrikeWait\(/);
    assert.match(hook, /useListMyFixedLoopReservations\(\s*\{ active: true \}/);
    assert.match(hook, /if \(!visible \|\| !isAuthenticated\) return;[\s\S]*setInterval\(refresh, ACTIVE_RIDE_POLL_MS\)/);
    assert.doesNotMatch(hook, /refetchInterval|AppState/);
  });

  it("a ride that is over: its rating is asked for at once, with no poll of its own", () => {
    assert.match(
      hook,
      /const now = openRides\(\{ trips: tripList, wait: waiting, reservations: ticketList \}\);\s*if \(rideOver\(openRef\.current, now\)\) \{\s*void queryClient\.invalidateQueries\(\{ queryKey: getGetPendingRatingQueryKey\(\) \}\);\s*\}[\s\S]*?openRef\.current = now;\s*\}, \[tripList, waiting, ticketList, queryClient\]\);/,
    );
    assert.equal(hook.match(/setInterval\(/g)?.length, 1);
  });

  it("a ride that begins closes the card on Home, so that Home shows the ride", () => {
    assert.match(hook, /if \(rideBegan\(openRef\.current, now\)\) beganRef\.current\?\.\(\);/);
    const home = read("../app/(tabs)/index.tsx");
    // Asked for also while a card is open: the cards are not drawn then.
    assert.match(home, /const rides = useActiveRide\(closePopup\);/);
    assert.match(home, /const closePopup = \(\) => setPopup\(null\);/);
    assert.match(home, /\{!popup && \(\s*<>\s*<ScrollView[^>]*>\s*<ActiveRideList limit=\{1\} \{\.\.\.rides\} \/>/);
  });

  it("a ticket kept on the phone is not an answer of now", () => {
    assert.match(
      hook,
      /ticketsKnown: positionKnown\(\{ offline, isError: reservations\.isError, dataUpdatedAt: reservations\.dataUpdatedAt \}, nowMs\),/,
    );
  });

  it("asks for the driver's name only once a driver accepted", () => {
    assert.match(hook, /status === "accepted"/);
    assert.match(hook, /enabled: isAuthenticated && accepted !== undefined/);
  });

  it("the hook uses those rules, and My rides says when a list did not load", () => {
    assert.match(hook, /const saved = ridesSaved\(offline, lists\)/);
    assert.match(hook, /failed: ridesFailed\(offline, lists\)/);
    assert.match(card, /"Could not load your active rides\. Trying again…"/);
  });

  it("saved data is labelled, and the card opens the ride", () => {
    assert.match(card, /"Saved · no signal"/);
    assert.match(card, /router\.push\(card\.href as never\)/);
  });

  it("large text: the words that an e-jeep did not leave are never cut off", () => {
    assert.match(card, /<AppText variant="bodyStrong" numberOfLines=\{card\.heading === "Late" \? undefined : 2\}>\s*\{card\.title\}/);
  });

  it("My rides shows every active ride", () => {
    assert.match(read("../app/(tabs)/rides.tsx"), /<ActiveRideCards \/>/);
  });
});
