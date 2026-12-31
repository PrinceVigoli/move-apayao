import assert from "node:assert/strict";
import { test } from "node:test";
import { loadOf, placeForHop, whoGotOff, type HeldPlace } from "./fixed-loop-hops";

/** Release 2, contract 4.1 and 4.6: counting people and picking places, without a database. The trip has 5 stops, so stretches 0 to 3. */
const LAST = 4;
let next = 1;
const seat = (number: number, segments: number[], more: Partial<HeldPlace> = {}): HeldPlace => ({
  reservationId: next++, type: "seated", number, segments, status: "boarded", source: "app", dropoffKind: "stop", pickupIndex: 0, dropoffIndex: 4, boardedAt: null, ...more,
});
const standing = (number: number, segments: number[], more: Partial<HeldPlace> = {}) => seat(number, segments, { ...more, type: "standing" });
const hopOn = { source: "walk_in", dropoffKind: "tell_driver" };
const booking = { status: "confirmed" };
const all = [0, 1, 2, 3];
const name = (place: { type: string; number: number } | null) => place && `${place.type} ${place.number}`;
const seats = (count: number, segments: number[], more: Partial<HeldPlace> = {}) => Array.from({ length: count }, (_, i) => seat(i + 1, segments, more));

test("the load of an empty e-jeep, and of one trip in the middle", () => {
  assert.deepEqual(loadOf([], 0), { onBoard: 0, seated: 0, standing: 0, booked: 0, capacity: 29, placesFree: 29, full: false, carried: 0 });
  const held = [
    seat(1, all), standing(1, [2, 3], hopOn),
    seat(2, [2, 3], booking), seat(3, [3], booking),
    // Gone, never came, taken back.
    seat(4, [], { status: "completed" }), seat(5, [], { status: "no_show" }), seat(6, [], { status: "cancelled" }),
  ];
  // Seat 3 is booked only from the next stop, so somebody can sit there until then.
  assert.deepEqual(loadOf(held, 2), { onBoard: 2, seated: 1, standing: 1, booked: 2, capacity: 29, placesFree: 26, full: false, carried: 3 });
});

test("people are counted by booking: one past their own stop, and two in one seat", () => {
  // Seat 1 is not held for this stretch any more, but its rider is still there.
  const past = seat(1, [0], { dropoffIndex: 1 });
  assert.deepEqual([loadOf([past], 2).onBoard, loadOf([past], 2).placesFree], [1, 28]);
  assert.equal(name(placeForHop([past], 2, LAST)), "seated 2");
  // They got on early, or booked the seat in the installed app: two people, one number.
  const twice = [past, seat(1, [2, 3])];
  assert.deepEqual([loadOf(twice, 2).onBoard, loadOf(twice, 2).placesFree], [2, 27]);
  // A booking that nobody answered at a stop behind holds nothing here.
  assert.equal(loadOf([seat(1, [0, 1], booking)], 2).placesFree, 29);
  // The trip was cancelled while somebody sat in it. When it comes back, that person has not ridden it.
  assert.equal(loadOf([seat(1, [], { status: "cancelled", boardedAt: new Date() })], 4).carried, 0);
});

test("full is exactly when nobody more can get on", () => {
  // A rider past their stop in seat 1, a booking for seat 2, and hop-ons until it is full.
  const held = [seat(1, [0]), seat(2, all, booking)];
  let count = 0;
  for (let place = placeForHop(held, 2, LAST); place; place = placeForHop(held, 2, LAST)) {
    assert.equal(loadOf(held, 2).placesFree, 27 - count);
    held.push(seat(place.number, [2, 3], { ...hopOn, type: place.type }));
    count++;
  }
  assert.equal(count, 27);
  assert.deepEqual([loadOf(held, 2).onBoard, loadOf(held, 2).booked, loadOf(held, 2).full], [28, 1, true]);
  // A late rider got on all the same: 30 people, and never a number below zero.
  const over = [...seats(19, all), ...Array.from({ length: 10 }, (_, i) => standing(i + 1, all)), seat(1, [0])];
  assert.deepEqual([loadOf(over, 1).onBoard, loadOf(over, 1).placesFree, loadOf(over, 1).full], [30, 0, true]);
});

test("a booking for this stretch keeps its places free, also in a seat that somebody past their stop is still in", () => {
  // Booked from stop 3 for 5; 26 hopped on at stop 2, and 3 of them get off at stop 3.
  const held = seats(5, [3], booking);
  for (let i = 0; i < 26; i++) {
    const place = placeForHop(held, 2, LAST)!;
    held.push(seat(place.number, [2, 3].filter((segment) => segment < place.until), { ...hopOn, type: place.type }));
  }
  for (let i = 0; i < 3; i++) held.splice(held.indexOf(whoGotOff(held, 3)!), 1);
  const load = loadOf(held, 3);
  assert.deepEqual([load.onBoard, load.booked, load.placesFree], [23, 5, 1]);
  // With that one place given, everybody who booked can still get on: 29.
  const last = placeForHop(held, 3, LAST)!;
  held.push(seat(last.number, [3], { ...hopOn, type: last.type }));
  assert.equal(placeForHop(held, 3, LAST), null);
  const boarded = held.map((place) => ({ ...place, status: "boarded" }));
  assert.deepEqual([loadOf(boarded, 3).onBoard, loadOf(boarded, 3).placesFree], [29, 0]);
});

test("a free place always has a number to give, whatever is held", () => {
  // A small repeatable generator: the same 5,000 trips every time.
  let state = 7;
  const random = (below: number) => (state = (state * 48_271) % 2_147_483_647) % below;
  for (let i = 0; i < 5_000; i++) {
    const held = Array.from({ length: random(40) }, () => {
      const from = random(4);
      const segments = all.slice(from, from + 1 + random(4 - from));
      const place = random(29);
      return seat(place < 19 ? place + 1 : place - 18, segments, { type: place < 19 ? "seated" : "standing", status: ["boarded", "confirmed"][random(2)]! });
    });
    const from = random(4);
    assert.equal(placeForHop(held, from, LAST) === null, loadOf(held, from).full, JSON.stringify(held));
  }
});

test("the place for someone who hops on: a seat to the end, then standing, then what is free the longest", () => {
  assert.equal(name(placeForHop([], 0, LAST)), "seated 1");
  // Seat 1 is booked from here, seat 2 from the next stop.
  assert.equal(name(placeForHop([seat(1, [1, 2], booking), seat(2, [2, 3], booking)], 1, LAST)), "seated 3");
  // Behind the e-jeep it does not matter.
  assert.equal(name(placeForHop([seat(1, [0], booking)], 1, LAST)), "seated 1");
  // No seat is free to the end, a standing place is.
  assert.equal(name(placeForHop([...seats(19, [3], booking)], 1, LAST)), "standing 1");
  // Nothing is free to the end: seat 8 and standing 4 are free until stop 3, the others until stop 2.
  const booked = [
    ...Array.from({ length: 19 }, (_, i) => seat(i + 1, i + 1 === 8 ? [3] : [2, 3], booking)),
    ...Array.from({ length: 10 }, (_, i) => standing(i + 1, i + 1 === 4 ? [3] : [2, 3], booking)),
  ];
  assert.deepEqual(placeForHop(booked, 1, LAST), { type: "seated", number: 8, until: 3 });
  assert.deepEqual(placeForHop(booked.filter((place) => name(place) !== "standing 9"), 1, LAST), { type: "standing", number: 9, until: LAST });
  assert.equal(placeForHop(booked, 2, LAST)?.until, 3);
  assert.equal(placeForHop(booked, 3, LAST), null);
});

test("who got off: due bookings, then hop-ons (standing first, then the highest seat), then the nearest drop-off", () => {
  const dueNext = seat(5, [0, 1], { dropoffIndex: 2 });
  const overdue = seat(6, [0], { dropoffIndex: 1 });
  const held = [
    seat(9, all, { dropoffIndex: 4 }), seat(8, [0, 1, 2], { dropoffIndex: 3 }),
    seat(2, [1, 2, 3], hopOn), seat(4, [1, 2, 3], hopOn), standing(1, [1, 2, 3], hopOn), standing(2, [1, 2, 3], hopOn),
    dueNext, overdue,
    seat(7, all, booking), seat(19, [], { status: "completed" }),
  ];
  const order: (string | null)[] = [];
  let left = held;
  for (let off = whoGotOff(left, 1); off; off = whoGotOff(left, 1)) {
    const gone = off;
    order.push(name(gone));
    left = left.filter((place) => place !== gone);
  }
  assert.deepEqual(order, ["seated 6", "seated 5", "standing 2", "standing 1", "seated 4", "seated 2", "seated 8", "seated 9"]);

  // A group stays together, so one booking is not half done while another starts.
  const group = seat(1, [0], { dropoffIndex: 1 });
  const party = [group, seat(4, [0], { dropoffIndex: 1, reservationId: group.reservationId }), standing(1, [0], { dropoffIndex: 1, reservationId: group.reservationId }), seat(3, [0], { dropoffIndex: 1 })];
  assert.equal(name(whoGotOff(party, 0)), "standing 1");
  assert.equal(name(whoGotOff(party.filter((place) => place.type === "seated"), 0)), "seated 4");
});

test("who got off, named by the driver: only that booking, and only when it is on board", () => {
  const ana = seat(3, all);
  const held = [standing(1, all, hopOn), ana, seat(4, all, { reservationId: ana.reservationId }), seat(5, all, booking), seat(6, [], { status: "completed" })];
  assert.equal(name(whoGotOff(held, 0, ana.reservationId)), "seated 4");
  for (const id of [held[3]!.reservationId, held[4]!.reservationId, 999]) assert.equal(whoGotOff(held, 0, id), null);
  assert.equal(whoGotOff([], 0), null);
});
