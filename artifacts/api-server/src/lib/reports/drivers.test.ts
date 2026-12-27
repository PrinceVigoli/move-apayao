import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDriverRows,
  buildVehicleRows,
  driverCancelRate,
  driversDocument,
  summarizeDrivers,
  type DriverReportRow,
  type DriverSources,
} from "./drivers";

const sources: DriverSources = {
  profiles: [
    { driverId: "d1", name: "Ana Lim", serviceClass: "etrike", approvalStatus: "approved" },
    { driverId: "d2", name: "Ben Cruz", serviceClass: "ctrike", approvalStatus: "approved" },
    { driverId: "d3", name: "Carla Diaz", serviceClass: "ejeep", approvalStatus: "approved" },
    // A pending applicant with no work is not listed.
    { driverId: "d4", name: "Dan Applicant", serviceClass: "etrike", approvalStatus: "pending" },
    // A revoked driver with work in the period is listed.
    { driverId: "d5", name: "Eve Former", serviceClass: "etrike", approvalStatus: "revoked" },
    // An approved driver with no work is listed with zeros.
    { driverId: "d6", name: "Fay Idle", serviceClass: "ctrike", approvalStatus: "approved" },
  ],
  trips: [
    { driverId: "d1", completed: 6, accepted: 8, driverCancels: 1, passengerNoShows: 1, passengerCancels: 2, km: 12.5, fares: 360 },
    { driverId: "d2", completed: 2, accepted: 2, driverCancels: 0, passengerNoShows: 0, passengerCancels: 0, km: 3.25, fares: 80 },
    { driverId: "d5", completed: 1, accepted: 4, driverCancels: 3, passengerNoShows: 0, passengerCancels: 0, km: 0, fares: 50 },
  ],
  walkUps: [{ driverId: "d2", completed: 3, km: 4.5, fares: 120 }],
  runs: [{ driverId: "d3", completed: 10, km: 150.75 }],
  ratings: [
    { driverId: "d1", sum: 27, count: 6 },
    { driverId: "d3", sum: 20, count: 5 },
    { driverId: "d3", sum: 4, count: 1 },
    { driverId: "d2", sum: 9, count: 2 },
  ],
};

function byId(rows: DriverReportRow[], id: string) {
  return rows.find((r) => r.driverId === id)!;
}

test("driverCancelRate: own cancels over accepted trips, blank without accepted trips", () => {
  assert.equal(driverCancelRate(1, 8), 0.125);
  assert.equal(driverCancelRate(1, 3), 0.3333);
  assert.equal(driverCancelRate(0, 0), null);
});

test("buildDriverRows lists approved drivers and anyone with work, by name", () => {
  const rows = buildDriverRows(sources);
  assert.deepEqual(rows.map((r) => r.name), ["Ana Lim", "Ben Cruz", "Carla Diaz", "Eve Former", "Fay Idle"]);
  const ana = byId(rows, "d1");
  assert.equal(ana.classLabel, "E-Trike");
  assert.equal(ana.tripsCompleted, 6);
  assert.equal(ana.driverCancellations, 1);
  assert.equal(ana.driverCancelRate, 0.125);
  assert.equal(ana.passengerNoShows, 1);
  assert.equal(ana.passengerCancellations, 2);
  assert.equal(ana.averageRating, 4.5);
  assert.equal(ana.ratingCount, 6);
  const ben = byId(rows, "d2");
  // Walk-ups add to km and fares and are counted on their own.
  assert.equal(ben.walkUpsCompleted, 3);
  assert.equal(ben.km, 7.75);
  assert.equal(ben.fares, 200);
  const carla = byId(rows, "d3");
  assert.equal(carla.runsCompleted, 10);
  assert.equal(carla.km, 150.75);
  // E-jeep fares are not recorded.
  assert.equal(carla.fares, null);
  assert.equal(carla.averageRating, 4);
  assert.equal(carla.ratingCount, 6);
  const fay = byId(rows, "d6");
  assert.equal(fay.tripsCompleted, 0);
  assert.equal(fay.driverCancelRate, null);
  assert.equal(fay.averageRating, null);
});

test("summarizeDrivers: class totals and overall equal the sums of the driver rows (A15)", () => {
  const rows = buildDriverRows(sources);
  const s = summarizeDrivers(rows);
  const sum = (f: (r: DriverReportRow) => number | null) => rows.reduce((a, r) => a + (f(r) ?? 0), 0);
  assert.equal(s.all.drivers, rows.length);
  assert.equal(s.all.tripsCompleted, sum((r) => r.tripsCompleted));
  assert.equal(s.all.walkUpsCompleted, sum((r) => r.walkUpsCompleted));
  assert.equal(s.all.runsCompleted, sum((r) => r.runsCompleted));
  assert.equal(s.all.driverCancellations, sum((r) => r.driverCancellations));
  assert.equal(s.all.km, Math.round(sum((r) => r.km) * 1000) / 1000);
  assert.equal(s.all.fares, Math.round(sum((r) => r.fares) * 100) / 100);
  assert.equal(s.all.ratingCount, sum((r) => r.ratingCount));
  // Weighted by the number of ratings, not a mean of driver means.
  assert.equal(s.all.averageRating, Math.round(((27 + 24 + 9) / 14) * 100) / 100);
  assert.equal(s.byClass.etrike.drivers, 2);
  assert.equal(s.byClass.etrike.activeDrivers, 2);
  assert.equal(s.byClass.ctrike.drivers, 2);
  assert.equal(s.byClass.ctrike.activeDrivers, 1);
  assert.equal(s.byClass.ejeep.fares, null);
});

test("summarizeDrivers: top 10 by completed work, and by rating with at least 5 ratings", () => {
  const s = summarizeDrivers(buildDriverRows(sources));
  assert.deepEqual(s.topByCompleted.map((r) => r.name), ["Carla Diaz", "Ana Lim", "Ben Cruz", "Eve Former"]);
  // Ben has 2 ratings only: left out.
  assert.deepEqual(s.topByRating.map((r) => r.name), ["Ana Lim", "Carla Diaz"]);
});

test("buildVehicleRows merges by plate, keeps the newest last seen, and lists active fleet vehicles", () => {
  const rows = buildVehicleRows([
    { plate: "abc 123 ", vehicleType: "e-trike", completed: 0, km: 0, lastSeenAt: new Date("2027-03-01T00:00:00Z"), listed: true },
    { plate: "ABC 123", vehicleType: null, completed: 4, km: 6.5, lastSeenAt: null, listed: false },
    { plate: "ABC 123", vehicleType: "tricycle", completed: 2, km: 1.25, lastSeenAt: new Date("2027-03-05T00:00:00Z"), listed: false },
    { plate: "IDLE 1", vehicleType: "e-jeepney", completed: 0, km: 0, lastSeenAt: null, listed: true },
    // A plate with no work that is not an active fleet vehicle is left out.
    { plate: "GONE 9", vehicleType: "e-trike", completed: 0, km: 0, lastSeenAt: new Date("2027-01-01T00:00:00Z"), listed: false },
    { plate: "  ", vehicleType: "e-trike", completed: 5, km: 1, lastSeenAt: null, listed: false },
  ]);
  assert.deepEqual(rows.map((r) => r.plate), ["ABC 123", "IDLE 1"]);
  assert.equal(rows[0]!.vehicleType, "e-trike");
  assert.equal(rows[0]!.tripsCompleted, 6);
  assert.equal(rows[0]!.km, 7.75);
  assert.equal(rows[0]!.lastSeenAt?.toISOString(), "2027-03-05T00:00:00.000Z");
});

test("driversDocument: Drivers and Vehicles sheets; hours online left out with a note", () => {
  const rows = buildDriverRows(sources);
  const doc = driversDocument({
    period: { from: "2027-03-01", to: "2027-03-31" },
    drivers: rows,
    vehicles: [],
    summary: summarizeDrivers(rows),
  });
  assert.equal(doc.title, "Driver and vehicle performance");
  assert.deepEqual(doc.sheets.map((s) => s.name), ["Drivers", "Vehicles"]);
  const headers = doc.sheets[0]!.columns.map((c) => c.header);
  for (const h of ["Name", "Class", "Trips completed", "Driver cancellations", "Driver cancel rate", "Passenger no-shows", "Passenger cancellations on their trips", "Km", "Recorded fares PHP", "Average rating", "Rating count"]) {
    assert.ok(headers.includes(h), h);
  }
  assert.equal(headers.some((h) => /hours online/i.test(h)), false);
  assert.ok(doc.notes.some((n) => /Hours online/.test(n)));
  // Release 2: such a ride is in none of the cancel figures, so the reader is told.
  assert.ok(doc.notes.some((n) => /did not accept a higher fare/.test(n)));
  assert.deepEqual(doc.sheets[1]!.columns.map((c) => c.header), ["Plate", "Type", "Trips / runs completed", "Km", "Last seen"]);
});
