import assert from "node:assert/strict";
import test from "node:test";
import { WALK_UP_SERVICE_LABEL } from "../walk-up";
import {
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

test("mergeTripRows sorts by time and keeps at most the cap", () => {
  const rows = fixtureRows();
  const merged = mergeTripRows([rows.slice(0, 5), rows.slice(5, 9), rows.slice(9)], 4);
  assert.equal(merged.length, 4);
  for (let i = 1; i < merged.length; i++) assert.ok(merged[i - 1]!.at.getTime() <= merged[i]!.at.getTime());
});

test("tripsDocument: Summary KPIs by service, a Trips sheet, notes on km and privacy", () => {
  const rows = fixtureRows();
  const doc = tripsDocument({
    period: { from: "2027-03-01", to: "2027-03-02" },
    rows,
    totalRows: rows.length,
    truncated: false,
    summary: summarizeTrips(rows),
  });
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
  assert.equal(doc.tops.length, 2);
});

test("tripsDocument hides the unassigned-trike column when there are none", () => {
  const rows = fixtureRows().filter((r) => r.service !== "trike");
  const doc = tripsDocument({ period: { from: "2027-03-01", to: "2027-03-02" }, rows, totalRows: rows.length, truncated: false, summary: summarizeTrips(rows) });
  assert.equal(doc.kpiTables[0]!.columns.includes("Trike (not yet assigned)"), false);
});

test("tripsDocument notes the row cap when the sheet is truncated", () => {
  const rows = fixtureRows();
  const doc = tripsDocument({ period: { from: "2027-03-01", to: "2027-03-02" }, rows: rows.slice(0, 2), totalRows: 60_000, truncated: true, summary: summarizeTrips(rows) });
  assert.ok(doc.notes.some((n) => /first 50,000 of 60,000/.test(n)));
});
