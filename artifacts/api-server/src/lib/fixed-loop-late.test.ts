import assert from "node:assert/strict";
import test from "node:test";
import { LATE_DEPARTURE_MS, pickupOpen, type FixedRun } from "./fixed-loop";
import { manilaDate } from "./manila-time";

/**
 * A trip that did not leave on time: the booking list, the passenger's map
 * (lib/map-live.ts, through `pickupOpen`) and the driver's home must mean the
 * same trip. The driver app keeps its own number, so this reads the real one:
 * its file is loaded at run time, outside this package's type check.
 */
type PickRun = (runs: { id: number; status: string; departureAt: string }[], nowMs: number) => { id: number } | null;

const MINUTE = 60_000;
const NOW = Date.now();
/** A scheduled trip of today that should have left this long ago. */
const trip = (lateMs: number, status = "scheduled") =>
  ({ id: 7, status, serviceDate: manilaDate(), departureAt: new Date(NOW - lateMs) }) as FixedRun;

test("a late trip takes bookings exactly as long as the driver's home shows it", async () => {
  const home = new URL("../../../driver/lib/ejeep-home.ts", import.meta.url).href;
  const { pickRun } = (await import(home)) as { pickRun: PickRun };
  for (const lateMs of [-60 * MINUTE, 0, MINUTE, 19 * MINUTE, LATE_DEPARTURE_MS, LATE_DEPARTURE_MS + 1, 21 * MINUTE, 40 * MINUTE, 61 * MINUTE]) {
    const run = trip(lateMs);
    const shown = pickRun([{ id: run.id, status: run.status, departureAt: run.departureAt.toISOString() }], NOW) !== null;
    assert.equal(pickupOpen(run, NOW), shown, `${lateMs / MINUTE} minutes late`);
    assert.equal(shown, lateMs <= 20 * MINUTE, `${lateMs / MINUTE} minutes late`);
  }
});

test("a trip that is boarding or on the road takes bookings however late it is", () => {
  for (const status of ["boarding", "on_route"]) assert.equal(pickupOpen(trip(90 * MINUTE, status), NOW), true, status);
  for (const status of ["completed", "cancelled"]) assert.equal(pickupOpen(trip(-MINUTE, status), NOW), false, status);
});
