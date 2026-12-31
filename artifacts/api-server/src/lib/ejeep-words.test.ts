import assert from "node:assert/strict";
import test from "node:test";
import { FIXED_LOOP_CANCEL_REASONS } from "@workspace/db/schema";
import {
  driverHasIt, driverLostIt, officeCancelled, officeEnded, officeRestored, rideAlreadyOver, rideCannotGoOn, rideDoesNotCome, rideRunsAfterAll,
  rideRunsAgain, switchedOff, switchedOn, type TripTime,
} from "./ejeep-words";

const trip = (time: string, direction: string, serviceDate = "2026-12-31"): TripTime =>
  ({ departureAt: new Date(`${serviceDate}T${time}:00+08:00`), direction, serviceDate });
const toLuna = trip("11:30", "to_asc");
const toPudtol = trip("16:00", "to_pudtol");
const now = new Date("2026-12-31T11:00:00+08:00");
const yesterday = new Date("2026-12-30T23:59:00+08:00");
const afterMidnight = new Date("2026-12-31T00:01:00+08:00");

test("a cancelled trip: which one, and why", () => {
  assert.deepEqual(rideDoesNotCome(toLuna, "broken", now), {
    title: "E-jeep trip cancelled", body: "The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken.",
  });
  const why = FIXED_LOOP_CANCEL_REASONS.map((reason) => rideDoesNotCome(toLuna, reason, now).body.replace("The 11:30 AM e-jeep to Luna does not come. ", ""));
  assert.deepEqual(why, [
    "The e-jeep is broken.", "The weather is too bad.", "The road is closed.", "There is no driver.", "It is a holiday.", "The office had to cancel it.",
  ]);
  // The driver's app sends no reason.
  assert.equal(rideDoesNotCome(toLuna, null, now).body, "The 11:30 AM e-jeep to Luna does not come.");
});

test("the day stands there only when it is not today, by the clock in Manila", () => {
  const tomorrow = "The 4:00 PM e-jeep to Pudtol on Thu, Dec 31 does not come. The weather is too bad.";
  assert.equal(rideDoesNotCome(toPudtol, "weather", yesterday).body, tomorrow);
  assert.equal(rideDoesNotCome(toPudtol, "weather", afterMidnight).body, "The 4:00 PM e-jeep to Pudtol does not come. The weather is too bad.");
  // Some versions of Node write a narrow blank before PM, which some phones show as a box.
  assert.match(tomorrow, /4:00 PM/);
  assert.doesNotMatch(rideDoesNotCome(toPudtol, "weather", yesterday).body, /[^\x20-\x7e]/);
});

test("who sits in it already reads that it does not leave", () => {
  assert.equal(rideDoesNotCome(toLuna, "broken", now, { onBoard: true }).body, "The 11:30 AM e-jeep to Luna does not leave. The e-jeep is broken.");
});

test("when it was the last trip of the day, nobody waits for the next one", () => {
  assert.equal(rideDoesNotCome(toLuna, "broken", now, { none: "day" }).body, "The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken. No more e-jeep trips today.");
  assert.equal(rideDoesNotCome(toLuna, "weather", yesterday, { none: "day" }).body, "The 11:30 AM e-jeep to Luna on Thu, Dec 31 does not come. The weather is too bad. No e-jeep comes on that day.");
  assert.equal(rideDoesNotCome(toLuna, "no_driver", now, { none: "off" }).body, "The 11:30 AM e-jeep to Luna does not come. There is no driver. The e-jeep does not run for some time.");
});

test("a trip that can't go on", () => {
  assert.deepEqual(rideCannotGoOn(toPudtol, "broken", now), {
    title: "E-jeep trip can't go on", body: "The 4:00 PM e-jeep to Pudtol can't go on. The e-jeep is broken.",
  });
  // "The office had to cancel it" would not be true, and the driver gives no reason.
  for (const reason of ["other", null] as const) assert.equal(rideCannotGoOn(toPudtol, reason, now).body, "The 4:00 PM e-jeep to Pudtol can't go on.");
});

test("a trip that comes back: with the old place, or book again", () => {
  assert.deepEqual(rideRunsAfterAll(toLuna, now), {
    title: "E-jeep trip runs after all", body: "The 11:30 AM e-jeep to Luna runs after all. Your place is still yours.",
  });
  assert.deepEqual(rideRunsAgain(toPudtol, yesterday), {
    title: "E-jeep trip runs again",
    body: "The 4:00 PM e-jeep to Pudtol on Thu, Dec 31 runs again. Your old ticket does not count. Book again in the app.",
  });
});

test("who must book again can't always: a trip that is long late is closed until people get on", () => {
  assert.deepEqual(rideRunsAgain(toLuna, new Date("2026-12-31T12:00:00+08:00"), false), {
    title: "E-jeep trip runs again",
    body: "The 11:30 AM e-jeep to Luna runs again, but late. Your old ticket does not count. You can get on without a booking when there is space.",
  });
});

test("a trip that comes back after its time runs late", () => {
  const at = (time: string) => new Date(`2026-12-31T${time}:00+08:00`);
  assert.equal(rideRunsAfterAll(toLuna, at("11:29")).body, "The 11:30 AM e-jeep to Luna runs after all. Your place is still yours.");
  for (const time of ["11:30", "12:10"]) assert.equal(rideRunsAfterAll(toLuna, at(time)).body, "The 11:30 AM e-jeep to Luna runs after all, but late. Your place is still yours.");
  // After 20 minutes the driver's app shows it only in the list of the day.
  assert.equal(officeRestored([toLuna], at("11:30")).body, "The 11:30 AM trip to Luna runs again. You find it under Details, Trips.");
  assert.equal(officeRestored([toLuna, toPudtol], at("11:45")).body, "2 trips of today run again. You find them under Details, Trips.");
});

test("a trip comes back that people sat in: the driver marks them again", () => {
  assert.equal(officeRestored([toLuna], now, true).body, "The 11:30 AM trip to Luna runs again. Mark again who is on board.");
  assert.equal(officeRestored([toLuna], new Date("2026-12-31T11:40:00+08:00"), true).body, "The 11:30 AM trip to Luna runs again. You find it under Details, Trips. Mark again who is on board.");
  assert.equal(switchedOn(true).body, "Passengers can book it again. You find your trips under Details, Trips. Mark again who is on board.");
});

test("a trip that nobody had ended was booked again: it is over", () => {
  assert.deepEqual(rideAlreadyOver(toLuna, now), {
    title: "E-jeep trip cancelled", body: "The 11:30 AM e-jeep to Luna is over already. Please book another trip.",
  });
});

test("the driver reads what the office did, once for all trips", () => {
  assert.deepEqual(officeCancelled([toLuna], now), { title: "E-jeep trip cancelled", body: "The office cancelled the 11:30 AM trip to Luna." });
  assert.deepEqual(officeCancelled([toLuna, toPudtol], now), { title: "E-jeep trips cancelled", body: "The office cancelled 2 trips of today." });
  assert.equal(officeCancelled([toLuna], yesterday).body, "The office cancelled the 11:30 AM trip to Luna on Thu, Dec 31.");
  assert.equal(officeCancelled([toLuna, toPudtol], yesterday).body, "The office cancelled 2 trips on Thu, Dec 31.");
  assert.equal(officeCancelled([toLuna, trip("06:00", "to_pudtol", "2027-01-01")], now).body, "The office cancelled 2 trips.");
  assert.deepEqual(officeRestored([toLuna], now), { title: "E-jeep trip runs again", body: "The 11:30 AM trip to Luna runs again." });
  assert.deepEqual(officeRestored([toLuna, toPudtol], now), { title: "E-jeep trips run again", body: "2 trips of today run again." });
  assert.equal(officeRestored([toLuna, toPudtol], yesterday).body, "2 trips on Thu, Dec 31 run again.");
  assert.deepEqual(officeEnded(toPudtol, now), { title: "E-jeep trip ended", body: "The office ended the 4:00 PM trip to Pudtol." });
});

test("the switch and the change of the driver: what they must do now", () => {
  assert.deepEqual(switchedOff(), { title: "The e-jeep is switched off", body: "Passengers can't book it now. The office tells you when it runs again." });
  assert.deepEqual(switchedOn(), { title: "The e-jeep is switched on", body: "Passengers can book it again. You find your trips under Details, Trips." });
  assert.deepEqual(driverHasIt({ enabled: true, onDuty: false }), { title: "You drive the e-jeep now", body: "Press \"Start duty\" in the app. Then you see your trips." });
  assert.equal(driverHasIt({ enabled: true, onDuty: true }).body, "Look at your trips in the app.");
  for (const onDuty of [true, false]) assert.equal(driverHasIt({ enabled: false, onDuty }).body, "The e-jeep is switched off now. The office tells you when it runs again.");
  assert.deepEqual(driverLostIt(true), { title: "Another driver has the e-jeep now", body: "Please press \"End duty\" in the app." });
  assert.deepEqual(driverLostIt(false), { title: "Another driver has the e-jeep now", body: "You don't need to do anything." });
});

test("the towns are the ones that the apps show", async () => {
  const { directionTown } = await import(new URL("../../../../lib/api-client-react/src/fixed-loop.ts", import.meta.url).href);
  for (const one of [toLuna, toPudtol]) assert.ok(rideDoesNotCome(one, null, now).body.includes(` e-jeep to ${directionTown(one.direction)} `));
});
