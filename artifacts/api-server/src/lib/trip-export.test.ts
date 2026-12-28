import assert from "node:assert/strict";
import test from "node:test";
import { LEGACY_DEFAULT_FARE_POLICY } from "./fare";
import {
  EXPORT_FOOTER,
  NO_TRIPS_TEXT,
  buildEjeepExport,
  buildTrikeExport,
  resolveTripExportRequest,
  tripExportFilename,
  withoutDropoff,
  type EjeepExportRun,
  type TrikeExportTrip,
  type WalkUpExportTrip,
} from "./trip-export";

const now = new Date("2027-03-10T16:30:00Z"); // 2027-03-11 00:30 in Manila
const driver = { name: "Juan Dela Cruz", plate: "ABC 123" };
const range = { from: "2027-03-01", to: "2027-03-11" };

// ---------------------------------------------------------------------------
// The request: Manila days, at most 366, `from` not in the future

test("a valid request resolves to the Manila range and format", () => {
  const r = resolveTripExportRequest({ from: "2027-03-01", to: "2027-03-11", format: "pdf" }, now);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.format, "pdf");
  assert.equal(r.range.startDate, "2027-03-01");
  assert.equal(r.range.endDate, "2027-03-11");
});

test("the range check is 366 days inclusive", () => {
  // 2026-03-11 .. 2027-03-11 is 366 days inclusive; one more is 367.
  const ok = resolveTripExportRequest({ from: "2026-03-11", to: "2027-03-11", format: "xlsx" }, now);
  assert.equal(ok.ok, true);
  const tooLong = resolveTripExportRequest({ from: "2026-03-10", to: "2027-03-11", format: "xlsx" }, now);
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) assert.match(tooLong.error, /366/);
});

test("from in the future is rejected; to in the future is cut back to today", () => {
  const future = resolveTripExportRequest({ from: "2027-03-12", to: "2027-03-20", format: "pdf" }, now);
  assert.equal(future.ok, false);
  const month = resolveTripExportRequest({ from: "2027-03-01", to: "2027-03-31", format: "pdf" }, now);
  assert.equal(month.ok, true);
  if (month.ok) assert.equal(month.range.endDate, "2027-03-11");
});

test("bad formats and bad dates are errors", () => {
  for (const query of [
    { from: "2027-03-01", to: "2027-03-11", format: "csv" },
    { from: "2027-03-01", to: "2027-03-11" },
    { from: "2027-03-05", to: "2027-03-04", format: "pdf" },
    { from: "March 1", to: "2027-03-04", format: "pdf" },
    { from: "2027-02-30", to: "2027-03-04", format: "pdf" },
    { to: "2027-03-04", format: "pdf" },
  ]) {
    const r = resolveTripExportRequest(query, now);
    assert.equal(r.ok, false, JSON.stringify(query));
    if (!r.ok) assert.ok(r.error.length > 0);
  }
});

test("the filename is move-trips-<yyyymmdd>-<yyyymmdd>.<ext>", () => {
  assert.equal(tripExportFilename({ startDate: "2027-03-01", endDate: "2027-03-11" }, "pdf"), "move-trips-20270301-20270311.pdf");
  assert.equal(tripExportFilename({ startDate: "2027-03-01", endDate: "2027-03-11" }, "xlsx"), "move-trips-20270301-20270311.xlsx");
});

// ---------------------------------------------------------------------------
// Trike rows

function trip(over: Partial<TrikeExportTrip> = {}): TrikeExportTrip {
  return {
    id: 1,
    completedAt: new Date("2027-03-01T02:00:00Z"),
    terminalName: null,
    pickupLat: 18.3012345,
    pickupLon: 121.3712345,
    dropoffLat: 18.2456789,
    dropoffLon: 121.4123456,
    distanceKm: 3,
    pickupLegKm: null,
    travelledKm: 3.2,
    travelledKmSource: "osrm_match",
    passengerCount: 2,
    fareAmount: 74, // 40 + 3 x 8 + 1 x 10
    rating: 5,
    policy: LEGACY_DEFAULT_FARE_POLICY,
    ...over,
  };
}

function walkUp(over: Partial<WalkUpExportTrip> = {}): WalkUpExportTrip {
  return {
    id: 7,
    endedAt: new Date("2027-03-02T02:00:00Z"),
    terminalName: "Luna Terminal",
    startLat: 18.3,
    startLon: 121.37,
    endLat: 18.25,
    endLon: 121.41,
    distanceM: 1500,
    distanceSource: "gps",
    passengerCount: 1,
    fare: 50,
    ...over,
  };
}

test("a trike row has the fare parts, km and passengers", () => {
  const doc = buildTrikeExport({ driver, range, trips: [trip()], walkUps: [], generatedAt: now });
  assert.equal(doc.kind, "trike");
  assert.equal(doc.rows.length, 1);
  const row = doc.rows[0]!;
  assert.equal(row.fare, 74);
  assert.equal(row.base, 40);
  assert.equal(row.distance, 24);
  assert.equal(row.extraPassengers, 10);
  assert.equal(row.minimumTopUp, 0);
  assert.equal(row.km, 3.2);
  assert.equal(row.passengers, 2);
  assert.equal(row.at.toISOString(), "2027-03-01T02:00:00.000Z");
});

test("the passengers' stars are in the office's file, never in the driver's own", () => {
  const input = { driver, range, trips: [trip({ rating: 5 })], walkUps: [walkUp()], generatedAt: now };
  const own = buildTrikeExport(input);
  assert.ok(!own.columns.some((c) => c.key === "rating" || /rating/i.test(c.header)));
  assert.deepEqual(own.rows.map((r) => r.rating), [null, null]);

  const office = buildTrikeExport({ ...input, forOffice: true });
  assert.deepEqual(office.columns.at(-1), { header: "Rating", key: "rating", type: "int", width: 8 });
  assert.deepEqual(office.columns.slice(0, -1), own.columns);
  assert.deepEqual(office.rows.map((r) => r.rating), [5, null]);
});

test("a trike row with a driver-to-pickup leg: distance covers both roads and Other stays 0", () => {
  // 40 + (1.5 + 2) x 8 = 68
  const doc = buildTrikeExport({
    driver,
    range,
    trips: [trip({ distanceKm: 2, pickupLegKm: 1.5, passengerCount: 1, fareAmount: 68 })],
    walkUps: [],
    generatedAt: now,
  });
  const row = doc.rows[0]!;
  assert.equal(row.distance, 28);
  assert.equal(row.other, 0);
  assert.equal(row.fare, row.base! + row.distance! + row.extraPassengers! + row.minimumTopUp! + row.other!);
});

test("trike rows carry no passenger name, phone, id or typed address", () => {
  const doc = buildTrikeExport({ driver, range, trips: [trip({ terminalName: "Luna Terminal" })], walkUps: [walkUp()], generatedAt: now });
  const keys = new Set(doc.rows.flatMap((r) => Object.keys(r)));
  for (const forbidden of ["passengerId", "passengerName", "passengerPhone", "phone", "fullName", "pickupAddress", "dropoffAddress", "passengerRef"]) {
    assert.ok(!keys.has(forbidden), forbidden);
  }
  for (const column of doc.columns) assert.ok(!/passenger (name|phone|id|ref)/i.test(column.header), column.header);
  // Places are the terminal's name or a point rounded to ~1 km.
  assert.equal(doc.rows[0]!.pickup, "Luna Terminal");
  assert.equal(doc.rows[0]!.dropoff, "18.25, 121.41");
});

test("km are measured km only; an unmeasured trip has no km", () => {
  const doc = buildTrikeExport({
    driver,
    range,
    trips: [trip({ travelledKm: 9, travelledKmSource: "no_gps" }), trip({ id: 2, travelledKm: 2.5, travelledKmSource: "gps" })],
    walkUps: [],
    generatedAt: now,
  });
  assert.equal(doc.rows[0]!.km, null);
  assert.equal(doc.rows[1]!.km, 2.5);
  assert.equal(doc.totals.km, 2.5);
});

test("a trip priced under a minimum fare shows the top-up", () => {
  const doc = buildTrikeExport({
    driver,
    range,
    trips: [
      trip({
        distanceKm: 1,
        passengerCount: 1,
        fareAmount: 40,
        policy: { baseFare: 20, perKmFare: 8, minimumFare: 40, extraPassengerFare: 10 },
      }),
    ],
    walkUps: [],
    generatedAt: now,
  });
  const row = doc.rows[0]!;
  assert.equal(row.fare, 40);
  assert.equal(row.base, 20);
  assert.equal(row.distance, 8);
  assert.equal(row.minimumTopUp, 12);
  // The parts always add up to the fare.
  assert.equal(row.fare, row.base! + row.distance! + row.extraPassengers! + row.minimumTopUp! + row.other!);
});

test("walk-ups are rows too, with the fare the driver entered and no breakdown", () => {
  const doc = buildTrikeExport({ driver, range, trips: [], walkUps: [walkUp()], generatedAt: now });
  const row = doc.rows[0]!;
  assert.equal(row.source, "Walk-up");
  assert.equal(row.fare, 50);
  assert.equal(row.base, null);
  assert.equal(row.rating, null);
  assert.equal(row.km, 1.5);
});

test("totals add up exactly: trips, km, passengers and fare in centavos", () => {
  const doc = buildTrikeExport({
    driver,
    range,
    trips: [trip({ fareAmount: 0.1 }), trip({ id: 2, fareAmount: 0.2 }), trip({ id: 3, fareAmount: null })],
    walkUps: [walkUp({ fare: 49.95 })],
    generatedAt: now,
  });
  assert.equal(doc.totals.count, 4);
  assert.equal(doc.totals.fare, 50.25);
  assert.equal(doc.totals.passengers, 2 + 2 + 2 + 1);
  assert.equal(doc.totals.km, 11.1);
  assert.equal(doc.empty, false);
});

test("rows are oldest first", () => {
  const doc = buildTrikeExport({
    driver,
    range,
    trips: [trip({ id: 2, completedAt: new Date("2027-03-05T02:00:00Z") }), trip({ id: 1, completedAt: new Date("2027-03-01T02:00:00Z") })],
    walkUps: [walkUp({ endedAt: new Date("2027-03-03T02:00:00Z") })],
    generatedAt: now,
  });
  assert.deepEqual(
    doc.rows.map((r) => r.at.toISOString().slice(0, 10)),
    ["2027-03-01", "2027-03-03", "2027-03-05"],
  );
});

test("an empty period still builds a document that says so", () => {
  const doc = buildTrikeExport({ driver, range, trips: [], walkUps: [], generatedAt: now });
  assert.equal(doc.empty, true);
  assert.equal(doc.rows.length, 0);
  assert.deepEqual(doc.totals, { count: 0, km: 0, passengers: 0, fare: 0 });
  assert.equal(NO_TRIPS_TEXT, "No trips in this period");
  assert.deepEqual(doc.period, range);
  assert.deepEqual(doc.driver, driver);
});

// ---------------------------------------------------------------------------
// E-Jeep rows

function run(over: Partial<EjeepExportRun> = {}): EjeepExportRun {
  return {
    id: 10,
    serviceName: "Pudtol - ASC loop",
    direction: "to_asc",
    startedAt: new Date("2027-03-01T00:05:00Z"),
    endedAt: new Date("2027-03-01T01:10:00Z"),
    distanceKm: 18.4,
    distanceSource: "gps",
    places: [
      { reservationId: 1, placeType: "seat", placeNumber: 1 },
      { reservationId: 1, placeType: "seat", placeNumber: 1 }, // second segment of the same place
      { reservationId: 2, placeType: "standing", placeNumber: 1 },
    ],
    ...over,
  };
}

test("an e-jeep row is one completed run: loop, times, km and passengers counted once", () => {
  const doc = buildEjeepExport({ driver, range, runs: [run()], generatedAt: now });
  assert.equal(doc.kind, "ejeep");
  const row = doc.rows[0]!;
  assert.equal(row.loop, "Pudtol - ASC loop (To ASC)");
  assert.equal(row.date, "2027-03-01");
  assert.equal(row.km, 18.4);
  assert.equal(row.passengers, 2);
  assert.equal(row.endedAt.toISOString(), "2027-03-01T01:10:00.000Z");
  assert.ok(!doc.columns.some((c) => /fare/i.test(c.header)));
});

test("e-jeep totals have runs, km and passengers and no fare", () => {
  const doc = buildEjeepExport({
    driver,
    range,
    runs: [run(), run({ id: 11, endedAt: new Date("2027-03-02T01:10:00Z"), distanceSource: "no_gps", places: [] })],
    generatedAt: now,
  });
  assert.deepEqual(doc.totals, { count: 2, km: 18.4, passengers: 2, fare: null });
});

test("an e-jeep period with no runs is empty", () => {
  const doc = buildEjeepExport({ driver, range, runs: [], generatedAt: now });
  assert.equal(doc.empty, true);
  assert.deepEqual(doc.totals, { count: 0, km: 0, passengers: 0, fare: null });
});

// ---------------------------------------------------------------------------
// The file for the admin of a town

test("without the drop-off: the column and every place are gone, the rest of the file is the same", () => {
  const doc = buildTrikeExport({ driver, range, trips: [trip()], walkUps: [walkUp({ endLat: 18.11, endLon: 121.22 })], generatedAt: now, forOffice: true });
  const forTown = withoutDropoff(doc);
  assert.deepEqual(forTown.columns, doc.columns.filter((c) => c.header !== "Drop-off"));
  assert.equal(forTown.columns.length, doc.columns.length - 1);
  for (const place of ["18.25, 121.41", "18.11, 121.22"]) {
    assert.ok(JSON.stringify(doc).includes(place), place);
    assert.ok(!JSON.stringify(forTown).includes(place), place);
  }
  assert.deepEqual(forTown.rows.map((r) => [r.pickup, r.fare, r.rating]), [["18.3, 121.37", 74, 5], ["Luna Terminal", 50, null]]);
  assert.deepEqual({ ...forTown, columns: doc.columns, rows: doc.rows }, doc);
});

test("without the drop-off: an e-jeep file never had one and stays as it is", () => {
  const doc = buildEjeepExport({ driver, range, runs: [run()], generatedAt: now });
  assert.deepEqual(withoutDropoff(doc), doc);
});

test("the PDF footer wording is the Part 19 text", () => {
  assert.equal(EXPORT_FOOTER, "Generated from MOVE Apayao records. Fares are recorded as collected in cash.");
});
