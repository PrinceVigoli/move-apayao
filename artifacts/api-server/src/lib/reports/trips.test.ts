import assert from "node:assert/strict";
import test from "node:test";
import type { AdminScope } from "../admin-scope";
import { WALK_UP_SERVICE_LABEL } from "../walk-up";
import {
  hourLabel,
  mergeTripRows,
  reservationRow,
  summarizeTrips,
  trikeTripRow,
  tripsDocument,
  walkUpRow,
  type ReservationSource,
  type TrikeTripSource,
  type TripReportRow,
  type WalkUpSource,
} from "./trips";

const PROVINCE: AdminScope = { kind: "province" };
const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };
const P1 = "11111111-aaaa-bbbb-cccc-000000000001";
const P2 = "22222222-aaaa-bbbb-cccc-000000000002";

function trike(over: Partial<TrikeTripSource> = {}): TrikeTripSource {
  return {
    id: 1,
    createdAt: new Date("2027-03-01T01:00:00Z"),
    vehicleClass: "etrike",
    requestedClass: "any",
    passengerId: P1,
    terminalName: null,
    pickupLat: 18.3012345,
    pickupLon: 121.3712345,
    dropoffLat: 18.2456789,
    dropoffLon: 121.4123456,
    driverName: "Juan Dela Cruz",
    plate: "ABC 123",
    distanceKm: 9.9,
    travelledKm: 4.25,
    travelledKmSource: "osrm_match",
    fareAmount: 60,
    status: "completed",
    rating: 5,
    cancelledByRole: null,
    cancelStage: null,
    cancelReasonCode: null,
    ...over,
  };
}

function reservation(over: Partial<ReservationSource> = {}): ReservationSource {
  return {
    id: 7,
    departureAt: new Date("2027-03-01T22:00:00Z"),
    passengerId: P2,
    source: "app",
    pickupStop: "Pudtol Plaza",
    dropoffStop: "ASC Gate",
    driverName: "Pedro Reyes",
    plate: "EJ 001",
    status: "completed",
    runStatus: "completed",
    rating: 4,
    cancelReasonCode: null,
    runCancelledAt: null,
    runCancelledBy: null,
    ...over,
  };
}

function walkUp(over: Partial<WalkUpSource> = {}): WalkUpSource {
  return {
    id: 3,
    startedAt: new Date("2027-03-02T02:00:00Z"),
    serviceClass: "ctrike",
    terminalName: "Luna Terminal",
    startLat: 18.30001,
    startLon: 121.37001,
    endLat: 18.2,
    endLon: 121.4,
    driverName: "Ana Lim",
    plate: "TRK 9",
    distanceM: 2500,
    distanceSource: "gps",
    fare: 40,
    status: "completed",
    closedByAdmin: false,
    closeReason: null,
    ...over,
  };
}

test("trikeTripRow: km is the measured travelled_km, never the fare route distance_km (C8)", () => {
  const row = trikeTripRow(trike({ distanceKm: 9.9, travelledKm: 4.25, travelledKmSource: "gps" }));
  assert.equal(row.km, 4.25);
  // Not measured on the road: no km at all.
  assert.equal(trikeTripRow(trike({ travelledKm: 4.25, travelledKmSource: "no_gps" })).km, null);
  assert.equal(trikeTripRow(trike({ travelledKm: null, travelledKmSource: null })).km, null);
});

test("trikeTripRow: passenger masked, terminal or 2-decimal coordinates, fare only when completed", () => {
  const row = trikeTripRow(trike());
  assert.equal(row.passengerRef, "11111111");
  assert.equal(row.reference, "T-1");
  assert.equal(row.serviceLabel, "E-Trike");
  assert.equal(row.pickup, "18.3, 121.37");
  assert.equal(row.dropoff, "18.25, 121.41");
  // A stored (passenger-typed) address never reaches the row, even if a
  // caller passes one along with the source.
  const typed = { pickupAddress: "Purok 3, house of Maria", dropoffAddress: "Block 7 Lot 2, Centro" };
  const withText = trikeTripRow({ ...trike(), ...typed } as TrikeTripSource);
  assert.equal(JSON.stringify(withText).includes("Purok"), false);
  assert.equal(JSON.stringify(withText).includes("Block 7"), false);
  assert.equal(row.farePhp, 60);
  // A terminal pickup shows the terminal name.
  assert.equal(trikeTripRow(trike({ terminalName: "Luna Terminal" })).pickup, "Luna Terminal");
  // A cancelled trip keeps its quote out of the recorded fares.
  const cancelled = trikeTripRow(
    trike({ status: "cancelled", cancelledByRole: "driver", cancelStage: "arrived", cancelReasonCode: "passenger_no_show" }),
  );
  assert.equal(cancelled.farePhp, null);
  assert.equal(cancelled.cancelledBy, "driver");
  assert.equal(cancelled.cancelStage, "arrived");
  assert.equal(cancelled.cancelReason, "passenger_no_show");
  // Nothing in the row carries contact data or the full id.
  const values = Object.entries(row).filter(([k]) => k !== "passengerKey").map(([, v]) => String(v));
  assert.equal(values.some((v) => v.includes(P1)), false);
});

test("trikeTripRow: the service follows the assigned class, then the requested one", () => {
  assert.equal(trikeTripRow(trike({ vehicleClass: "ctrike" })).service, "ctrike");
  assert.equal(trikeTripRow(trike({ vehicleClass: null, requestedClass: "etrike", status: "cancelled" })).service, "etrike");
  const unassigned = trikeTripRow(trike({ vehicleClass: null, requestedClass: "any", status: "cancelled" }));
  assert.equal(unassigned.service, "trike");
});

test("reservationRow: stops as places, walk-ins have no passenger, no km or fare recorded", () => {
  const row = reservationRow(reservation());
  assert.equal(row.service, "ejeep");
  assert.equal(row.serviceLabel, "E-Jeep");
  assert.equal(row.reference, "EJ-7");
  assert.equal(row.passengerRef, "22222222");
  assert.equal(row.pickup, "Pudtol Plaza");
  assert.equal(row.dropoff, "ASC Gate");
  assert.equal(row.km, null);
  assert.equal(row.farePhp, null);
  const walkIn = reservationRow(reservation({ source: "walk_in", passengerId: null }));
  assert.equal(walkIn.passengerRef, "Walk-in");
  assert.equal(walkIn.passengerKey, null);
  // Cancelled by the operator when the whole run was cancelled.
  const runCancelled = reservationRow(reservation({ status: "cancelled", runStatus: "cancelled", rating: null }));
  assert.equal(runCancelled.cancelledBy, "operator");
  assert.equal(runCancelled.cancelReason, "run_cancelled");
  const passengerCancelled = reservationRow(reservation({ status: "cancelled", cancelReasonCode: "changed_mind", rating: null }));
  assert.equal(passengerCancelled.cancelledBy, "passenger");
  assert.equal(passengerCancelled.cancelReason, "changed_mind");
});

test("reservationRow: the operator took the ride away, also when the trip ran after all; a passenger's own cancel stays theirs", () => {
  const who = (over: Partial<ReservationSource>) => {
    const row = reservationRow(reservation({ status: "cancelled", rating: null, ...over }));
    return [row.cancelledBy, row.cancelReason];
  };
  const runCancelledAt = new Date("2027-03-01T21:00:00Z");
  assert.deepEqual(who({ runCancelledAt, runStatus: "cancelled", runCancelledBy: "office" }), ["operator", "run_cancelled"]);
  // Brought back and driven: the trip itself says nothing any more. Then: ended on the way.
  assert.deepEqual(who({ runCancelledAt, runStatus: "completed" }), ["operator", "run_cancelled"]);
  assert.deepEqual(who({ runCancelledAt, runStatus: "completed", runCancelledBy: "driver" }), ["operator", "run_cancelled"]);
  // They had cancelled, with or without a reason, before the trip was cancelled or ended on the way.
  assert.deepEqual(who({ runStatus: "cancelled", runCancelledBy: "office" }), ["passenger", null]);
  assert.deepEqual(who({ runStatus: "cancelled", runCancelledBy: "office", cancelReasonCode: "changed_mind" }), ["passenger", "changed_mind"]);
  assert.deepEqual(who({ runStatus: "completed", runCancelledBy: "office" }), ["passenger", null]);
  // An older server wrote neither when nor who: without a reason it was most likely the trip.
  assert.deepEqual(who({ runStatus: "cancelled" }), ["operator", "run_cancelled"]);
  assert.deepEqual(who({ runStatus: "cancelled", cancelReasonCode: "other" }), ["passenger", "other"]);
  // Who rode on a trip that ended on the way cancelled nothing.
  assert.equal(reservationRow(reservation({ runCancelledBy: "office" })).cancelledBy, null);
});

test("walkUpRow: its own service, measured km from metres, terminal as pickup", () => {
  const row = walkUpRow(walkUp());
  assert.equal(row.service, "walk_up");
  assert.equal(row.serviceLabel, WALK_UP_SERVICE_LABEL);
  assert.equal(row.reference, "W-3");
  assert.equal(row.passengerRef, null);
  assert.equal(row.pickup, "Luna Terminal");
  assert.equal(row.dropoff, "18.2, 121.4");
  assert.equal(row.km, 2.5);
  assert.equal(row.farePhp, 40);
  assert.equal(walkUpRow(walkUp({ distanceSource: "no_gps" })).km, null);
  const cancelled = walkUpRow(walkUp({ status: "cancelled", fare: null, closedByAdmin: true, closeReason: "stuck" }));
  assert.equal(cancelled.cancelledBy, "admin");
  assert.equal(cancelled.cancelReason, "stuck");
  assert.equal(walkUpRow(walkUp({ terminalName: null })).pickup, "18.3, 121.37");
});

function fixtureRows(): TripReportRow[] {
  return [
    trikeTripRow(trike({ id: 1, fareAmount: 60.1, travelledKm: 1.111, rating: 5 })),
    trikeTripRow(trike({ id: 2, fareAmount: 45.2, travelledKm: 2.222, rating: 3, passengerId: P2 })),
    trikeTripRow(trike({ id: 3, status: "cancelled", cancelledByRole: "passenger", rating: null, travelledKm: null })),
    trikeTripRow(trike({ id: 4, vehicleClass: "ctrike", fareAmount: 30.3, travelledKm: 3.333, rating: null })),
    trikeTripRow(trike({ id: 5, vehicleClass: null, requestedClass: "any", status: "cancelled", rating: null, createdAt: new Date("2027-03-02T03:00:00Z") })),
    reservationRow(reservation({ id: 1 })),
    reservationRow(reservation({ id: 2, status: "no_show", rating: null })),
    reservationRow(reservation({ id: 3, source: "walk_in", passengerId: null, rating: null })),
    reservationRow(reservation({ id: 4, passengerId: P1, rating: 2 })),
    walkUpRow(walkUp({ id: 1, fare: 40.4, distanceM: 1500 })),
    walkUpRow(walkUp({ id: 2, status: "cancelled", fare: null })),
  ];
}

const documentOf = (rows: TripReportRow[], scope: AdminScope = PROVINCE) =>
  tripsDocument(
    {
      period: { from: "2027-03-01", to: "2027-03-02" },
      rows,
      totalRows: rows.length,
      truncated: false,
      summary: summarizeTrips(rows),
    },
    scope,
  );

test("summarizeTrips: totals per service and overall equal the sums of the detail rows (A15)", () => {
  const rows = fixtureRows();
  const s = summarizeTrips(rows);
  const sum = (xs: (number | null)[]) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);

  assert.equal(s.all.total, rows.length);
  assert.equal(s.all.completed, rows.filter((r) => r.status === "completed").length);
  assert.equal(s.all.cancelled, rows.filter((r) => r.status === "cancelled").length);
  assert.equal(s.all.km, Math.round(sum(rows.map((r) => r.km)) * 1000) / 1000);
  assert.equal(s.all.fares, Math.round(sum(rows.map((r) => r.farePhp)) * 100) / 100);

  assert.equal(s.byService.etrike.total, 3);
  assert.equal(s.byService.etrike.completed, 2);
  assert.equal(s.byService.etrike.cancelled, 1);
  assert.equal(s.byService.etrike.km, 3.333);
  assert.equal(s.byService.etrike.fares, 105.3);
  assert.equal(s.byService.etrike.uniquePassengers, 2);
  assert.equal(s.byService.etrike.averageRating, 4);
  assert.equal(s.byService.etrike.noShow, null, "no-show is an e-jeep figure");
  assert.equal(s.byService.ctrike.total, 1);
  assert.equal(s.byService.trike.total, 1);

  assert.equal(s.byService.ejeep.total, 4);
  assert.equal(s.byService.ejeep.noShow, 1);
  assert.equal(s.byService.ejeep.completed, 3);
  // Walk-ins have no account: P2 and P1 only.
  assert.equal(s.byService.ejeep.uniquePassengers, 2);
  assert.equal(s.byService.ejeep.km, null, "e-jeep km are recorded per run");
  assert.equal(s.byService.ejeep.fares, null, "no e-jeep fares are recorded");
  assert.equal(s.byService.ejeep.averageRating, 3);

  assert.equal(s.byService.walk_up.total, 2);
  assert.equal(s.byService.walk_up.km, 1.5);
  assert.equal(s.byService.walk_up.fares, 40.4);
  assert.equal(s.byService.walk_up.uniquePassengers, null);

  // P1 and P2 across every service, counted once each.
  assert.equal(s.all.uniquePassengers, 2);
  assert.equal(s.all.noShow, 1);
  assert.equal(s.all.ratingCount, 4);
  assert.equal(s.all.averageRating, 3.5);
});

test("trikeTripRow: a cancelled trip adds no km, even with a stored measurement", () => {
  const row = trikeTripRow(trike({ status: "cancelled", cancelledByRole: "admin", travelledKm: 4.25, travelledKmSource: "osrm_match" }));
  assert.equal(row.km, null);
});

test("summarizeTrips: busiest days are Manila days and pickups are counted by label", () => {
  const s = summarizeTrips(fixtureRows());
  // Reservation departures at 22:00Z and walk-ups at 02:00Z fall on 03-02 in Manila.
  assert.deepEqual(s.busiestDays[0], { date: "2027-03-02", trips: 7, completed: 4 });
  assert.deepEqual(s.busiestDays[1], { date: "2027-03-01", trips: 4, completed: 3 });
  assert.ok(s.busiestDays.length <= 10);
  assert.equal(s.topPickups[0]!.pickup, "18.3, 121.37");
  assert.equal(s.topPickups[0]!.trips, 5);
});

test("summarizeTrips: busiest hours are Manila hours of the day, most trips first, then the earlier hour", () => {
  const at = (iso: string, status = "completed") => trikeTripRow(trike({ createdAt: new Date(iso), status }));
  const s = summarizeTrips([
    at("2027-03-01T15:59:59Z"), // a second before midnight in Manila
    at("2027-03-02T03:30:00Z"), // 11:30
    at("2027-03-01T23:00:00Z"), // 07:00 on 03-02
    at("2027-03-02T23:59:59Z", "cancelled"), // 07:59 on 03-03
    at("2027-03-01T16:00:00Z"), // midnight
  ]);
  assert.deepEqual(s.busiestHours, [
    { hour: 7, trips: 2, completed: 1 },
    { hour: 0, trips: 1, completed: 1 },
    { hour: 11, trips: 1, completed: 1 },
    { hour: 23, trips: 1, completed: 1 },
  ]);
});

test("summarizeTrips: busiest hours count every service like busiest days do, at most ten hours", () => {
  const s = summarizeTrips(fixtureRows());
  assert.deepEqual(s.busiestHours, [
    { hour: 6, trips: 4, completed: 3 },
    { hour: 9, trips: 4, completed: 3 },
    { hour: 10, trips: 2, completed: 1 },
    { hour: 11, trips: 1, completed: 0 },
  ]);
  // One trip in the hour after midnight, two in the next, and so on.
  const many = Array.from({ length: 12 }, (_, hour) =>
    Array.from({ length: hour + 1 }, () => trikeTripRow(trike({ createdAt: new Date(Date.UTC(2027, 2, 1, 16 + hour)) }))),
  ).flat();
  assert.deepEqual(summarizeTrips(many).busiestHours.map((h) => h.hour), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
});

test("hourLabel: an hour of the day in words", () => {
  assert.equal(hourLabel(7), "7 AM – 8 AM");
  assert.equal(hourLabel(11), "11 AM – 12 PM");
  assert.equal(hourLabel(12), "12 PM – 1 PM");
  assert.equal(hourLabel(23), "11 PM – 12 AM");
  assert.equal(hourLabel(0), "12 AM – 1 AM");
});

/** A trike request that ended because no driver was found. */
const unserved = (over: Partial<TrikeTripSource> = {}) =>
  trikeTripRow(
    trike({
      vehicleClass: null,
      requestedClass: "ctrike",
      driverName: null,
      plate: null,
      travelledKm: null,
      travelledKmSource: null,
      status: "cancelled",
      rating: null,
      cancelledByRole: "system",
      cancelStage: "requested",
      cancelReasonCode: "no_driver_found",
      ...over,
    }),
  );

test("summarizeTrips: no driver found counts the trike requests the server ended for it, and no other cancel", () => {
  const luna = { terminalName: "Luna Terminal" };
  const s = summarizeTrips([
    unserved({ ...luna }),
    unserved({ ...luna, cancelReasonCode: "offer_timeouts_exhausted", passengerId: P2 }),
    unserved({ ...luna, cancelReasonCode: "no_driver_available", requestedClass: "etrike" }),
    unserved({ requestedClass: "any" }),
    unserved({ ...luna, cancelledByRole: "passenger", cancelReasonCode: "waited_too_long_for_match" }),
    // Before cancel reasons were kept, a cancel without one could be anybody's.
    unserved({ ...luna, cancelReasonCode: null }),
    trikeTripRow(trike({ ...luna })),
    reservationRow(reservation({ status: "cancelled", runStatus: "cancelled" })),
    walkUpRow(walkUp({ status: "cancelled" })),
  ]);
  assert.deepEqual(s.noDriver, [
    { pickup: "Luna Terminal", requests: 3, passengers: 2 },
    { pickup: "18.3, 121.37", requests: 1, passengers: 1 },
  ]);
});

test("summarizeTrips: no driver found keeps the ten places with the most requests", () => {
  const rows = Array.from({ length: 12 }, (_, i) =>
    Array.from({ length: i + 1 }, () => unserved({ terminalName: `Terminal ${i + 1}` })),
  ).flat();
  assert.deepEqual(
    summarizeTrips(rows).noDriver.map((p) => p.requests),
    [12, 11, 10, 9, 8, 7, 6, 5, 4, 3],
  );
});

test("mergeTripRows sorts by time and keeps at most the cap", () => {
  const rows = fixtureRows();
  const merged = mergeTripRows([rows.slice(0, 5), rows.slice(5, 9), rows.slice(9)], 4);
  assert.equal(merged.length, 4);
  for (let i = 1; i < merged.length; i++) assert.ok(merged[i - 1]!.at.getTime() <= merged[i]!.at.getTime());
});

test("tripsDocument: Summary KPIs by service, a Trips sheet, notes on km and privacy", () => {
  const rows = fixtureRows();
  const doc = documentOf(rows);
  assert.equal(doc.key, "trips");
  assert.equal(doc.title, "Trips and ridership");
  assert.equal(doc.sheets.length, 1);
  assert.equal(doc.sheets[0]!.name, "Trips");
  const headers = doc.sheets[0]!.columns.map((c) => c.header);
  for (const h of ["Date and time", "Service", "Reference", "Passenger ref", "Pickup", "Drop-off", "Driver", "Plate", "Distance km", "Fare PHP", "Status", "Rating"]) {
    assert.ok(headers.includes(h), h);
  }
  const kpis = doc.kpiTables[0]!;
  assert.deepEqual(kpis.columns, ["C-Trike", "E-Trike", "Trike (not yet assigned)", WALK_UP_SERVICE_LABEL, "E-Jeep", "All services"]);
  const total = kpis.rows.find((r) => r.label === "Total")!;
  assert.deepEqual(total.values, [1, 3, 1, 2, 4, 11]);
  assert.ok(doc.notes.some((n) => /first 8 characters/.test(n)));
  assert.deepEqual(
    doc.tops.map((t) => [t.title, t.columns.map((c) => c.header)]),
    [
      ["Busiest days", ["Date", "Trips", "Completed"]],
      ["Busiest hours", ["Hour", "Trips", "Completed"]],
      ["Most-used pickup areas and stops", ["Pickup area or stop", "Trips"]],
      ["No driver found", ["Pickup area or terminal", "Requests", "Passengers"]],
    ],
  );
  assert.deepEqual(doc.tops[1]!.rows[0], { hour: "6 AM – 7 AM", trips: 4, completed: 3 });
});

const FEW_NOTE = "“few” means one or two passengers.";
const noDriverTable = (doc: ReturnType<typeof tripsDocument>) => doc.tops.find((t) => t.title === "No driver found");
const requestsAt = (terminalName: string, passengers: string[]) =>
  passengers.map((passengerId) => unserved({ terminalName, passengerId }));

test("tripsDocument: a place where one or two passengers found no driver shows no numbers, only \"few\"", () => {
  const doc = documentOf([
    ...requestsAt("Luna Terminal", ["a", "b", "c", "a"]),
    ...requestsAt("Pudtol Terminal", ["a", "a", "a", "b", "b", "b"]),
    ...requestsAt("Flora Terminal", ["a"]),
    ...requestsAt("Conner Terminal", ["a", "b", "c", "d", "e"]),
  ]);
  // The places without numbers come last, by name: their rank would give the number away.
  assert.deepEqual(noDriverTable(doc)?.rows, [
    { pickup: "Conner Terminal", requests: 5, passengers: 5 },
    { pickup: "Luna Terminal", requests: 4, passengers: 3 },
    { pickup: "Flora Terminal", requests: "few", passengers: "few" },
    { pickup: "Pudtol Terminal", requests: "few", passengers: "few" },
  ]);
  assert.ok(doc.notes.includes(FEW_NOTE));
});

test("tripsDocument explains \"few\" only where it is used", () => {
  const doc = documentOf(requestsAt("Luna Terminal", ["a", "b", "c"]));
  assert.deepEqual(noDriverTable(doc)?.rows, [{ pickup: "Luna Terminal", requests: 3, passengers: 3 }]);
  assert.ok(!doc.notes.includes(FEW_NOTE));
});

test("tripsDocument: a town's report has the busiest hours, but not the requests without a driver", () => {
  const doc = documentOf(requestsAt("Luna Terminal", ["a"]), LUNA);
  assert.deepEqual(
    doc.tops.map((t) => t.title),
    ["Busiest days", "Busiest hours", "Most-used pickup areas and stops"],
  );
  assert.ok(!doc.notes.includes(FEW_NOTE));
});

test("tripsDocument: a town's file does not say where a passenger got off, neither as a column nor in the rows", () => {
  const rows = fixtureRows();
  const [province, luna] = [documentOf(rows).sheets[0]!, documentOf(rows, LUNA).sheets[0]!];
  assert.deepEqual(luna.columns, province.columns.filter((c) => c.header !== "Drop-off"));
  assert.equal(luna.rows.length, rows.length);
  for (const place of ["18.25, 121.41", "ASC Gate", "18.2, 121.4"]) {
    assert.ok(JSON.stringify(province).includes(place), place);
    assert.ok(!JSON.stringify(luna).includes(place), place);
  }
  assert.deepEqual(luna.rows.map((r) => r.pickup), rows.map((r) => r.pickup), "where they got on stays");
});

test("tripsDocument hides the unassigned-trike column when there are none", () => {
  const doc = documentOf(fixtureRows().filter((r) => r.service !== "trike"));
  assert.equal(doc.kpiTables[0]!.columns.includes("Trike (not yet assigned)"), false);
});

test("tripsDocument notes the row cap when the sheet is truncated, and its small tables count every row", () => {
  const rows = fixtureRows();
  const doc = tripsDocument(
    { period: { from: "2027-03-01", to: "2027-03-02" }, rows: rows.slice(0, 2), totalRows: 60_000, truncated: true, summary: summarizeTrips(rows) },
    PROVINCE,
  );
  assert.ok(doc.notes.some((n) => /first 50,000 of 60,000/.test(n)));
  assert.equal(doc.tops[1]!.rows.reduce((sum, r) => sum + Number(r.trips), 0), rows.length);
});
