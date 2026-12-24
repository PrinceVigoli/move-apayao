/** The card for a booked passenger when the e-jeep comes near (release 2, D25). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import type { FixedLoopReservation, FixedLoopRun, PassengerMapPin } from "@workspace/api-client-react";
import {
  CLOSED_CARD,
  HOP_QUIET_MS,
  askFor,
  bookedPeople,
  bookedPlaces,
  cardShown,
  cardStep,
  cardTitle,
  cardWhere,
  closeForLater,
  freshPins,
  type CardState,
} from "./booked-near";
import { acceptsTouch } from "./ejeep-home";
import { driverFaq } from "./faq-content";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const LAT = 18.2;
/** `m` metres north of the first stop. */
const north = (m: number) => LAT + m / 111_195;
const at = (m: number) => ({ latitude: north(m), longitude: 121.3 });
/** Stops 1 km apart. */
const STOPS = ["Pudtol Terminal", "Cabatacan", "Payanan", "ASC"].map((name, i) => ({ key: `s${i}`, name, lat: north(i * 1000), lon: 121.3 }));
const RUN = { id: 2, status: "on_route", currentStopIndex: 0, stops: STOPS } as unknown as FixedLoopRun;
const NEW_SERVER = { boardsAnywhere: true };
const NOW = Date.parse("2026-12-28T16:10:00+08:00");

const booking = (id: number, name: string, over: Partial<FixedLoopReservation> = {}) =>
  ({
    id,
    passengerName: name,
    status: "confirmed",
    source: "app",
    seats: [id],
    standing: [],
    pickupIndex: 1,
    dropoffIndex: 3,
    pickupName: "Cabatacan",
    dropoffName: "ASC",
    ...over,
  }) as FixedLoopReservation;
/** Booked on the road, 400 m after the first stop. */
const onRoad = { pickupIndex: 0, pickup: { kind: "spot", lat: north(400), lon: 121.3, label: "Between A and B", segment: 0 } } as const;
const pin = (reservationId: number, m: number, ageMs = 1_000) =>
  ({
    reservationId,
    name: "Ana Reyes",
    hasAvatar: true,
    avatarVersion: "v1",
    lat: north(m),
    lon: 121.3,
    capturedAt: new Date(NOW - ageMs).toISOString(),
  }) as unknown as PassengerMapPin;

type Input = Parameters<typeof bookedPlaces>[0];
const places = (over: Partial<Input> = {}) =>
  bookedPlaces({ run: RUN, reservations: [], me: at(0), pins: [], rules: NEW_SERVER, ...over });
/** Who the card shows, starting closed. */
const opened = (over: Partial<Input>, state: CardState = CLOSED_CARD, quiet = false) => {
  const now = places(over);
  return cardShown(cardStep(state, now, quiet), now).map((p) => p.booking.id);
};

test("the card opens within 80 m of the booked stop", () => {
  const reservations = [booking(1, "Ana")];
  assert.deepEqual(opened({ reservations, me: at(1000 - 90) }), []);
  assert.deepEqual(opened({ reservations, me: at(1000 - 75) }), [1]);
  assert.deepEqual(opened({ reservations, me: at(1000 + 75) }), [1]);
});

test("... of the booked point on the road, not of the stop before it", () => {
  const reservations = [booking(1, "Ana", onRoad)];
  assert.deepEqual(opened({ reservations, me: at(0) }), []);
  assert.deepEqual(opened({ reservations, me: at(330) }), [1]);
});

test("... or of the passenger's phone, whichever is nearer", () => {
  const reservations = [booking(1, "Ana")];
  assert.deepEqual(opened({ reservations, me: at(500), pins: [pin(1, 560)] }), [1]);
  // Her phone is far, but this is the stop she booked.
  assert.deepEqual(opened({ reservations, me: at(1000), pins: [pin(1, 300)] }), [1]);
  // Somebody else's phone.
  assert.deepEqual(opened({ reservations, me: at(500), pins: [pin(9, 500)] }), []);
});

test("freshPins: a phone's place older than 45 seconds is not used", () => {
  const pins = [pin(1, 0, 45_000), pin(2, 0, 46_000)];
  assert.deepEqual(freshPins(pins, NOW).map((p) => p.reservationId), [1]);
  assert.deepEqual(freshPins(undefined, NOW), []);
});

test("only a booking that can be answered now", () => {
  const near = { me: at(1000) };
  for (const status of ["boarded", "completed", "cancelled", "no_show"] as const) {
    assert.deepEqual(opened({ ...near, reservations: [booking(1, "Ana", { status })] }), [], status);
  }
  const reservations = [booking(1, "Ana")];
  for (const status of ["scheduled", "completed", "cancelled"] as const) {
    assert.deepEqual(opened({ ...near, reservations, run: { ...RUN, status } }), [], status);
  }
  // An old server takes it only at the booking's own stop.
  assert.deepEqual(opened({ ...near, reservations, rules: { boardsAnywhere: false } }), []);
  assert.deepEqual(opened({ ...near, reservations, rules: { boardsAnywhere: false }, run: { ...RUN, currentStopIndex: 1 } }), [1]);
  assert.deepEqual(opened({ ...near, reservations, rules: null }), [], "the list was never loaded");
});

test("a stop without a map pin, or no GPS: when that stop is the current one", () => {
  const stops = STOPS.map((s, i) => (i === 1 ? { ...s, lat: null, lon: null } : s));
  const reservations = [booking(1, "Ana")];
  const atStop = { ...RUN, currentStopIndex: 1 };
  assert.deepEqual(opened({ reservations, run: { ...RUN, stops }, me: at(1000) }), []);
  assert.deepEqual(opened({ reservations, run: { ...atStop, stops }, me: at(1000) }), [1]);
  assert.deepEqual(opened({ reservations, me: null }), []);
  assert.deepEqual(opened({ reservations, run: atStop, me: null }), [1]);
  // On the road after that stop is not at it.
  assert.deepEqual(opened({ reservations: [booking(1, "Ana", onRoad)], me: null }), []);
});

test("it stays while the e-jeep rolls on, and closes by itself 150 m away", () => {
  const reservations = [booking(1, "Ana")];
  const step = (state: CardState, m: number) => cardStep(state, places({ reservations, me: at(m) }), false);
  const open = step(CLOSED_CARD, 1000);
  assert.deepEqual(open.open, [1]);
  assert.equal(step(open, 1120), open, "nothing changed: the same object, so no redraw");
  assert.deepEqual(step(open, 1160).open, []);
  // The GPS is gone for a moment: not a reason to close.
  assert.equal(cardStep(open, places({ reservations, me: null }), false), open);
});

test("Later: closed until the e-jeep was more than 150 m away and is back", () => {
  const reservations = [booking(1, "Ana")];
  const step = (state: CardState, m: number) => cardStep(state, places({ reservations, me: at(m) }), false);
  let state = closeForLater(step(CLOSED_CARD, 1000), [1]);
  for (const m of [1000, 1100, 1010]) {
    state = step(state, m);
    assert.deepEqual(cardShown(state, places({ reservations, me: at(m) })), [], `${m}`);
  }
  // No GPS and no answer from the server do not end "Later" either.
  state = cardStep(state, places({ reservations, me: null }), false);
  state = cardStep(state, [], false);
  assert.deepEqual(step(state, 1000).open, []);
  state = step(state, 1200);
  assert.deepEqual(step(state, 1000).open, [1]);
});

test("Later is for the passengers on the card, not for the next one", () => {
  const ana = booking(1, "Ana");
  const ben = booking(2, "Ben", onRoad);
  const later = closeForLater(cardStep(CLOSED_CARD, places({ reservations: [ana], me: at(1000) }), false), [1]);
  assert.deepEqual(opened({ reservations: [ana, ben], me: at(400) }, later), [2]);
  // A new booking at the same stop.
  assert.deepEqual(opened({ reservations: [ana, booking(3, "Carl")], me: at(1000) }, later), [3]);
});

test("the driver opens it from 'Next' or the map, also far away or after Later", () => {
  const reservations = [booking(1, "Ana")];
  const later = closeForLater(CLOSED_CARD, [1]);
  const asked = askFor(later, [1]);
  assert.deepEqual(opened({ reservations, me: at(0) }, asked), [1]);
  // It stays until it is answered or closed.
  const next = cardStep(asked, places({ reservations, me: at(300) }), false);
  assert.deepEqual(cardShown(next, places({ reservations, me: at(300) })).length, 1);
  assert.deepEqual(opened({ reservations, me: at(300) }, closeForLater(next, [1])), []);
});

test("the passenger cancels or gets on: the card closes with the next list", () => {
  const open = cardStep(CLOSED_CARD, places({ reservations: [booking(1, "Ana")], me: at(1000) }), false);
  for (const status of ["cancelled", "boarded", "no_show"] as const) {
    const now = places({ reservations: [booking(1, "Ana", { status })], me: at(1000) });
    assert.deepEqual(cardShown(cardStep(askFor(open, [1]), now, false), now), [], status);
  }
});

test("it does not open for 2 seconds after a hop tap, and takes no touch for its first 600 ms", () => {
  const near = { reservations: [booking(1, "Ana")], me: at(1000) };
  assert.equal(HOP_QUIET_MS, 2_000);
  assert.deepEqual(opened(near, CLOSED_CARD, true), []);
  assert.deepEqual(opened(near, CLOSED_CARD, false), [1]);
  // One that is open already stays.
  assert.deepEqual(opened(near, cardStep(CLOSED_CARD, places(near), false), true), [1]);
  assert.equal(acceptsTouch(0, 599), false);
});

test("cardTitle: 'is here' only when her phone is here", () => {
  const reservations = [booking(1, "Ana Reyes")];
  const title = (over: Partial<Input>) => cardTitle(places({ reservations, ...over }));
  assert.equal(title({ me: at(1000), pins: [pin(1, 1020)] }), "Ana is here");
  assert.equal(title({ me: at(1000) }), "Ana booked here");
  assert.equal(title({ me: at(1000), pins: [pin(1, 300)] }), "Ana booked here", "her phone is 700 m away");
  assert.equal(title({ me: null, pins: [pin(1, 1000)], run: { ...RUN, currentStopIndex: 1 } }), "Ana booked here");
  // Opened by the driver, before or after the place.
  assert.equal(title({ me: at(0) }), "Ana");
  assert.equal(title({ me: at(880) }), "Ana", "still 120 m to go");
  const two = [booking(1, "Ana Reyes", { seats: [7], standing: [2] })];
  assert.equal(cardTitle(places({ reservations: two, me: at(1000) })), "Ana booked here · 2 people");
});

test("cardTitle: two or more bookings are one list, counted in people", () => {
  const reservations = [booking(1, "Ana"), booking(2, "Ben", { seats: [2, 3] })];
  assert.deepEqual(opened({ reservations, me: at(1000) }), [1, 2]);
  assert.equal(cardTitle(places({ reservations, me: at(1000) })), "3 booked passengers here");
  assert.equal(cardTitle(places({ reservations, me: at(0) })), "3 booked passengers");
});

test("cardWhere: the place and the seat", () => {
  assert.equal(cardWhere(booking(7, "Ana", { ...onRoad, seats: [7] }), STOPS), "Between stops 1 and 2 · Seat 07");
  assert.equal(cardWhere(booking(7, "Ana", { seats: [7, 8] }), STOPS), "Cabatacan · Seats 07, 08");
  // The numbers are the ones on the map: a stop without a pin has none there.
  const stops = STOPS.map((s, i) => (i === 1 ? { ...s, lat: null, lon: null } : s));
  assert.equal(cardWhere(booking(7, "Ana", { ...onRoad, seats: [7] }), stops), "Between A and B · Seat 07");
});

test("'Not here' is offered only on the road: before that they may still come", () => {
  const input = { reservations: [booking(1, "Ana", { pickupIndex: 0 })], me: at(0) };
  assert.deepEqual(places({ ...input, run: { ...RUN, status: "boarding" } })[0].actions, ["board"]);
  assert.deepEqual(places(input)[0].actions, ["board", "no_show"]);
});

test("bookedPeople: a shared place, else the booked point on the road; a stop has its number already", () => {
  const people = bookedPeople([booking(1, "Ana Reyes", onRoad), booking(2, "Ben", onRoad), booking(3, "Carl")], [pin(1, 390)]);
  assert.deepEqual(
    people.map((p) => [p.id, p.label, p.isLive, p.avatarVersion]),
    [["1", "Ana", true, "v1"], ["2", "Ben", false, undefined]],
  );
  assert.ok(Math.abs(people[0].coordinate.latitude - north(390)) < 1e-9);
  // Nobody who cancelled or is on board already.
  assert.deepEqual(bookedPeople([booking(1, "Ana", { ...onRoad, status: "boarded" })], [pin(1, 390)]), []);
  assert.deepEqual(bookedPeople([booking(1, "Ana")], [{ ...pin(1, 1), hasAvatar: false }]).map((p) => p.avatarVersion), [undefined]);
});

// --- Wiring ------------------------------------------------------------------------------------------

test("wiring: the card takes the place of the buttons, never of the map or SOS", () => {
  const panel = read("../components/FixedLoopOperatorPanel.tsx");
  assert.match(panel, /bottomOverride=\{\s*card\.shown\.length > 0 \? \(\s*<BookedPassengerCard/);
  assert.match(panel, /people=\{bookedPeople\(/);
  assert.match(panel, /onPersonPress=/);
  // Only a "+ 1" or "− 1" keeps it closed for a moment.
  assert.match(panel, /onHop=\{\(kind\) => \{\s*card\.holdBack\(\);\s*void tap\(\{ kind \}\);/);
  const hook = read("../hooks/useBookedCard.ts");
  assert.match(hook, /setTimeout\(\(\) => setQuiet\(false\), HOP_QUIET_MS\)/);
  const ui = read("../components/ejeep/BookedPassengerCard.tsx");
  assert.match(ui, /const press = useTouchGuard\(/);
  // Every answer waits for the guard: `answer` and "Later" are made with `press`.
  assert.match(ui, /const answer = \([^)]*\) =>\s*press\(/);
  for (const handler of ui.match(/onPress=\{[^}]*/g) ?? []) assert.match(handler, /onPress=\{(press\(onLater|answer\(|onPress$)/, handler);
  assert.doesNotMatch(ui, /<ScrollView|<Modal|Alert\./);
});

test("wiring: who is near is measured only from a live position", () => {
  const panel = read("../components/FixedLoopOperatorPanel.tsx");
  assert.match(panel, /const me = livePoint\(position, gate\.locationOff\);/);
  assert.match(panel, /bookedPlaces\(\{ run, reservations: tickets, me, pins, rules \}\)/);
  // The same for "120 m ahead" and for "Arrived" turning lime.
  assert.match(panel, /const way = \{[^}]*\bme,\s*\}/);
});

test("wiring: where passengers are is read every 5 seconds and never kept on the phone", () => {
  const hook = read("../hooks/usePassengerPins.ts");
  assert.match(hook, /queryFn: \(\) => getPassengerMapPins\(runId/);
  assert.match(hook, /refetchInterval: 5_000/);
  assert.match(hook, /gcTime: 0/);
  assert.match(hook, /freshPins\(/);
  assert.equal(existsSync(new URL("../components/PassengerPickupMap.tsx", import.meta.url)), false);
});

test("wiring: Common questions names only buttons that are there", () => {
  const screens = ["EjeepBottomBar", "UndoBar", "EjeepSheet", "BookedPassengerCard"]
    .map((f) => read(`../components/ejeep/${f}.tsx`))
    .concat(read("./ejeep-home.ts"))
    .join("\n");
  const ejeep = driverFaq("ejeep", "ejeep").filter((item) => ["hop-on", "undo", "not-here", "arrived"].includes(item.id));
  assert.equal(ejeep.length, 4);
  const named = ejeep.flatMap((item) => [...`${item.q} ${item.a}`.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  assert.ok(named.length >= 6);
  for (const name of named) assert.ok(screens.includes(name), name);
});
