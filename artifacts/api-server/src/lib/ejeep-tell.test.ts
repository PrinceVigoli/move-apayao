import assert from "node:assert/strict";
import test from "node:test";
import { helpsUntil } from "./ejeep-tell";

/** How long a message about a trip that does not come still helps somebody who booked it. */

const NOW = Date.parse("2026-12-31T12:00:00+08:00");
const at = (minutes: number) => new Date(NOW + minutes * 60_000);
const maybe = (minutes: number | null) => (minutes === null ? null : at(minutes));
const left = (until: Date) => (until.getTime() - NOW) / 60_000;
const minutes = (status: string, departs: number, booked: number, started: number | null = null, restored: number | null = null) =>
  left(helpsUntil({ status, departureAt: at(departs), startedAt: maybe(started), restoredAt: maybe(restored) }, { createdAt: at(booked) }));

test("it never left: an hour from its time on, or from the booking when that came later", () => {
  assert.equal(minutes("scheduled", 40, -300), 100);
  assert.equal(minutes("cancelled", -20, -300), 40);
  assert.equal(minutes("boarding", -65, -1), 59);
  assert.equal(minutes("cancelled", -65, -70), -5);
});

test("it came back late: who read that it runs after all waits from then on", () => {
  assert.equal(minutes("cancelled", -65, -300, null, -25), 35);
  assert.equal(minutes("scheduled", -65, -300, null, -70), -5);
  assert.equal(minutes("cancelled", 40, -300, null, -25), 100, "its time is still to come");
  assert.equal(minutes("completed", -90, -300, -30, -40), 90, "it left after that");
});

test("the driver has no booking", () => {
  const run = { status: "cancelled", departureAt: at(-65), startedAt: null };
  assert.deepEqual([null, at(-25)].map((restoredAt) => left(helpsUntil({ ...run, restoredAt }))), [-5, 35]);
});

test("it had left: two hours, because people can book it until it ends", () => {
  assert.equal(minutes("completed", -70, -90, -30), 90);
  assert.equal(minutes("completed", -300, -10, -290), 110);
  assert.equal(minutes("cancelled", -62, -70, 0), 120, "the driver cancelled it before the first stop");
  // From before the start of a trip was saved.
  assert.equal(minutes("on_route", -30, -90), 90);
});
