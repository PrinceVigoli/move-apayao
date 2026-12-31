import assert from "node:assert/strict";
import test from "node:test";
import { ejeepProblems, type BookedTrip } from "./ejeep-problems";

/** When the office reads that something is wrong with the e-jeep, to the minute. */

// 11:42 AM on Thursday, 31 December, in Manila.
const NOW = new Date("2026-12-31T03:42:00Z");
const TODAY = "2026-12-31";
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
let id = 0;
const trip = (departsInMin: number, booked: number, more: Partial<BookedTrip["run"]> = {}): BookedTrip => ({
  booked,
  run: { id: ++id, serviceDate: TODAY, direction: "to_asc", status: "scheduled", departureAt: at(departsInMin), startedAt: null, ...more },
});
const fine = { now: NOW, mayDrive: true, onDuty: true, isAtFirstStop: () => false };
const short = (trips: BookedTrip[], how: Partial<typeof fine> = {}) =>
  ejeepProblems(trips, { ...fine, ...how }).map(({ kind, runId, people, more }) => [kind, trips.findIndex(({ run }) => run.id === runId), people, more]);

test("nothing is wrong", () => {
  assert.deepEqual(short([]), []);
  assert.deepEqual(short([trip(-9, 6), trip(31, 6), trip(-300, 0), trip(-4, 6, { status: "on_route", startedAt: at(-2) })]), []);
  assert.deepEqual(short([trip(5, 0), trip(60, 0)], { onDuty: false, mayDrive: false }), [], "nobody has booked");
  assert.deepEqual(short([trip(-200, 6, { status: "cancelled" }), trip(-300, 4, { status: "completed", startedAt: at(-295) })]), []);
});

test("a booked trip that has not left: from ten minutes on, until somebody cancels it or the day is over", () => {
  assert.deepEqual(short([trip(-10, 6)]), [["not_left", 0, 6, 0]]);
  assert.deepEqual(short([trip(-12, 6, { status: "boarding" })]), [["not_left", 0, 6, 0]], "people are getting on, but it does not leave");
  // Three in a row: the oldest is named, the others are counted.
  assert.deepEqual(short([trip(-12, 6), trip(-42, 2), trip(-72, 0), trip(-222, 1), trip(20, 9)]), [["not_left", 3, 1, 2]]);
  assert.deepEqual(short([trip(-1_440, 6, { serviceDate: "2026-12-30" })]), [], "yesterday");
  const [problem] = ejeepProblems([trip(-12, 6)], { ...fine, isAtFirstStop: () => true });
  assert.deepEqual(problem, {
    kind: "not_left", runId: id, serviceDate: TODAY, direction: "to_asc", departureAt: at(-12).toISOString(), startedAt: null, people: 6, more: 0, atFirstStop: true,
  });
});

test("the driver is not on duty half an hour before a booked trip", () => {
  assert.deepEqual(short([trip(30, 6), trip(60, 2)], { onDuty: false }), [["not_on_duty", 0, 6, 0]]);
  assert.deepEqual(short([trip(31, 6)], { onDuty: false }), []);
  assert.deepEqual(short([trip(0, 0), trip(-9, 6), trip(29, 1)], { onDuty: false }), [["not_on_duty", 1, 6, 1]]);
  assert.deepEqual(short([trip(-10, 6), trip(20, 2)], { onDuty: false }), [["not_left", 0, 6, 0]], "one box, the worse one");
});

test("nobody may drive it and people have booked, today or on another day", () => {
  const next = trip(2_880, 3, { serviceDate: "2027-01-02" });
  assert.deepEqual(short([trip(60, 0), next, trip(4_320, 1, { serviceDate: "2027-01-03" })], { mayDrive: false, onDuty: false }), [["nobody_may_drive", 1, 3, 1]]);
  assert.deepEqual(short([trip(-12, 6), next], { mayDrive: false }), [["nobody_may_drive", 0, 6, 1]], "that is why it has not left");
  assert.deepEqual(short([trip(-61, 6)], { mayDrive: false }), [["not_left", 0, 6, 0]], "nobody waits for it any more, but it still stands there");
});

test("a trip that nobody ended: after three hours, or on the next day", () => {
  const road = (minutes: number, more: Partial<BookedTrip["run"]> = {}) => trip(minutes, 4, { status: "on_route", startedAt: at(minutes + 4), ...more });
  assert.deepEqual(short([road(-184)]), []);
  assert.deepEqual(short([road(-185)]), [["trip_open", 0, 4, 0]]);
  assert.deepEqual(short([road(-600, { serviceDate: "2026-12-30" })]), [["trip_open", 0, 4, 0]]);
  // People were getting on and it never left: one box for one trip.
  assert.deepEqual(short([trip(-181, 5, { status: "boarding" })]), [["trip_open", 0, 5, 0]]);
  assert.deepEqual(short([trip(-179, 5, { status: "boarding" })]), [["not_left", 0, 5, 0]]);
  // With a second thing that is wrong.
  assert.deepEqual(short([road(-185), trip(-15, 2)]), [["trip_open", 0, 4, 0], ["not_left", 1, 2, 0]]);
});
