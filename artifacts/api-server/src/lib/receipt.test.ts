import assert from "node:assert/strict";
import test from "node:test";
import { LEGACY_DEFAULT_FARE_POLICY } from "./fare";
import {
  RECEIPT_FOOTER,
  buildReservationReceipt,
  buildTripReceipt,
  maskEmail,
  pickDriverIdentity,
  receiptAccess,
  receiptFilename,
  receiptSnapshotFields,
  receiptSummary,
  reservationReceiptNumber,
  shortDriverName,
  tripReceiptNumber,
  type ReservationReceiptSource,
  type TripReceiptSource,
} from "./receipt";

const trip = (over: Partial<TripReceiptSource> = {}): TripReceiptSource => ({
  id: 42,
  passengerName: "Maria Santos",
  startedAt: new Date("2027-03-10T00:05:00Z"), // 08:05 Manila
  completedAt: new Date("2027-03-10T00:25:00Z"), // 08:25 Manila
  pickupAddress: "Rizal St, Luna",
  dropoffAddress: null,
  pickupTerminalName: null,
  pickupLat: 18.3012345,
  pickupLon: 121.3712345,
  dropoffLat: 18.2456789,
  dropoffLon: 121.4123456,
  distanceKm: 3,
  pickupLegKm: null,
  passengerCount: 1,
  fareAmount: 64,
  policy: LEGACY_DEFAULT_FARE_POLICY,
  driverName: "Juan Dela Cruz",
  plate: "ABC 123",
  vehicleClass: "etrike",
  ...over,
});

const reservation = (over: Partial<ReservationReceiptSource> = {}): ReservationReceiptSource => ({
  id: 7,
  passengerName: "Maria Santos",
  serviceName: "Luna-Pudtol E-Jeep",
  direction: "to_pudtol",
  serviceDate: "2027-03-10",
  departureAt: new Date("2027-03-10T00:00:00Z"),
  arrivalAt: new Date("2027-03-10T01:00:00Z"),
  pickupName: "Luna Plaza",
  dropoffName: "Pudtol Market",
  driverName: "Carla Diaz",
  unitLabel: "EJ-01",
  ...over,
});

test("receipt numbers are MA-T-/MA-E- plus the id padded to 6, and longer ids are kept whole", () => {
  assert.equal(tripReceiptNumber(42), "MA-T-000042");
  assert.equal(reservationReceiptNumber(7), "MA-E-000007");
  assert.equal(tripReceiptNumber(1234567), "MA-T-1234567");
  assert.equal(receiptFilename("MA-T-000042"), "move-receipt-MA-T-000042.pdf");
});

test("driver name: first name plus last initial", () => {
  assert.equal(shortDriverName("Juan Dela Cruz"), "Juan C.");
  assert.equal(shortDriverName("  carla   diaz "), "carla d.");
  assert.equal(shortDriverName("Juan"), "Juan");
  assert.equal(shortDriverName(""), null);
  assert.equal(shortDriverName(null), null);
});

test("trip receipt: number, Manila times, places, passengers, driver", () => {
  const r = buildTripReceipt(trip({ passengerCount: 2 }));
  assert.equal(r.kind, "trip");
  assert.equal(r.number, "MA-T-000042");
  assert.equal(r.passengerName, "Maria Santos");
  assert.equal(r.pickupAtManila, "2027-03-10 08:05");
  assert.equal(r.dropoffAtManila, "2027-03-10 08:25");
  assert.equal(r.pickupAt, "2027-03-10T00:05:00.000Z");
  assert.equal(r.passengers, 2);
  assert.deepEqual(r.driver, { name: "Juan C.", plate: "ABC 123", vehicleClass: "E-Trike" });
  assert.equal(r.footer, RECEIPT_FOOTER);
  assert.equal(
    RECEIPT_FOOTER,
    "This is a trip receipt from MOVE Apayao, not an official receipt. Fare paid in cash to the driver.",
  );
});

test("places: the passenger's own typed address, else the terminal, else a point rounded to 2 decimals", () => {
  const a = buildTripReceipt(trip());
  assert.equal(a.pickupLabel, "Rizal St, Luna");
  assert.equal(a.dropoffLabel, "18.25, 121.41");
  const b = buildTripReceipt(trip({ pickupAddress: "  ", pickupTerminalName: "Luna Terminal" }));
  assert.equal(b.pickupLabel, "Luna Terminal");
  // After account deletion the addresses are blank and the points coarse.
  const c = buildTripReceipt(trip({ pickupAddress: null, dropoffAddress: null, pickupLat: 18.3, pickupLon: 121.37 }));
  assert.equal(c.pickupLabel, "18.3, 121.37");
});

test("fare lines add up to the total (3 km, 2 passengers: base 40, distance 24, extra 10)", () => {
  const r = buildTripReceipt(trip({ passengerCount: 2, fareAmount: 74 }));
  assert.equal(r.fare.totalLabel, "Total fare (cash)");
  assert.deepEqual(r.fare.lines, [
    { label: "Base fare", amount: 40 },
    { label: "Distance", amount: 24 },
    { label: "Extra passengers", amount: 10 },
  ]);
  assert.equal(r.fare.total, 74);
  const sum = r.fare.lines.reduce((s, l) => s + Math.round(l.amount * 100), 0);
  assert.equal(sum, 7400);
});

test("fare lines: peso rounding is folded into Distance so the lines still add up", () => {
  // 3.2 km x 8 = 25.6 -> fare 40 + 25.6 = 65.6 -> 66.
  const r = buildTripReceipt(trip({ distanceKm: 3.2, fareAmount: 66 }));
  assert.deepEqual(r.fare.lines, [
    { label: "Base fare", amount: 40 },
    { label: "Distance", amount: 26 },
  ]);
  assert.equal(r.fare.total, 66);
});

test("fare lines: the driver's road to the pickup has its own line, and nothing is in Other", () => {
  // 1.5 + 2.0 km = 28 pesos, 40 + 28 = 68.
  const r = buildTripReceipt(trip({ distanceKm: 2, pickupLegKm: 1.5, fareAmount: 68 }));
  assert.deepEqual(r.fare.lines, [
    { label: "Base fare", amount: 40 },
    { label: "Driver to pickup", amount: 12 },
    { label: "Trip distance", amount: 16 },
  ]);
  assert.equal(r.fare.total, 68);
  assert.equal(r.pickupKm, 1.5);
  assert.equal(r.distanceKm, 2, "the trip km stay the trip only");
});

test("fare lines: with a pickup leg, rounding goes to the trip line and the lines still add up", () => {
  // 0.7 + 3 km = 29.6 -> 69.6 -> 70.
  const r = buildTripReceipt(trip({ distanceKm: 3, pickupLegKm: 0.7, fareAmount: 70 }));
  assert.deepEqual(r.fare.lines, [
    { label: "Base fare", amount: 40 },
    { label: "Driver to pickup", amount: 5.6 },
    { label: "Trip distance", amount: 24.4 },
  ]);
});

test("fare lines: a very short trip never shows an amount below zero", () => {
  // 0.55 + 0.01 km = 4.48 -> 44: rounding takes more than the trip's own 0.08.
  const r = buildTripReceipt(trip({ distanceKm: 0.01, pickupLegKm: 0.55, fareAmount: 44 }));
  assert.deepEqual(r.fare.lines, [
    { label: "Base fare", amount: 40 },
    { label: "Driver to pickup", amount: 4 },
  ]);
});

test("pickup km: rounded to 2 decimals, null on a trip from before release 2, whose lines are unchanged", () => {
  assert.equal(buildTripReceipt(trip({ pickupLegKm: 1.456 })).pickupKm, 1.46);
  const old = buildTripReceipt(trip());
  assert.equal(old.pickupKm, null);
  assert.deepEqual(old.fare.lines, [
    { label: "Base fare", amount: 40 },
    { label: "Distance", amount: 24 },
  ]);
});

test("fare lines: minimum top-up", () => {
  const r = buildTripReceipt(trip({ distanceKm: 0.2, fareAmount: 50, policy: { ...LEGACY_DEFAULT_FARE_POLICY, minimumFare: 50 } }));
  assert.deepEqual(
    r.fare.lines.map((l) => l.label),
    ["Base fare", "Distance", "Minimum fare top-up"],
  );
  assert.equal(r.fare.lines.reduce((s, l) => s + Math.round(l.amount * 100), 0), 5000);
});

test("fare lines: an amount the policy cannot explain is its own Other line", () => {
  const r = buildTripReceipt(trip({ fareAmount: 100 })); // policy explains 64
  assert.deepEqual(r.fare.lines, [
    { label: "Base fare", amount: 40 },
    { label: "Distance", amount: 24 },
    { label: "Other", amount: 36 },
  ]);
  assert.equal(r.fare.lines.reduce((s, l) => s + Math.round(l.amount * 100), 0), 10000);
});

test("fare lines: no policy means the whole fare is Other", () => {
  const r = buildTripReceipt(trip({ policy: null, fareAmount: 85 }));
  assert.deepEqual(r.fare.lines, [{ label: "Other", amount: 85 }]);
  assert.equal(r.fare.total, 85);
});

test("a trip with no recorded fare has no lines and a null total", () => {
  const r = buildTripReceipt(trip({ fareAmount: null }));
  assert.deepEqual(r.fare.lines, []);
  assert.equal(r.fare.total, null);
});

test("missing distance is null (the screens and the PDF show a dash)", () => {
  assert.equal(buildTripReceipt(trip({ distanceKm: null })).distanceKm, null);
  assert.equal(buildTripReceipt(trip({ distanceKm: 3.456 })).distanceKm, 3.46);
});

test("missing times are null, not invented", () => {
  const r = buildTripReceipt(trip({ startedAt: null }));
  assert.equal(r.pickupAt, null);
  assert.equal(r.pickupAtManila, null);
});

test("no passenger contact fields anywhere in either receipt", () => {
  const json = JSON.stringify([buildTripReceipt(trip()), buildReservationReceipt(reservation())]);
  assert.ok(!/phone|email|mobile|contact/i.test(json));
  // The source types themselves have none either: extra keys never pass through.
  const withExtra = { ...trip(), phone: "+639170000001", email: "maria@example.com" } as TripReceiptSource;
  const out = JSON.stringify(buildTripReceipt(withExtra));
  assert.ok(!out.includes("+639170000001") && !out.includes("maria@example.com"));
});

test("reservation receipt: number, loop, stops, run date and times, driver, unit, no fare", () => {
  const r = buildReservationReceipt(reservation());
  assert.equal(r.kind, "reservation");
  assert.equal(r.number, "MA-E-000007");
  assert.equal(r.loopName, "Luna-Pudtol E-Jeep");
  assert.equal(r.directionLabel, "To Pudtol");
  assert.equal(r.boardingStop, "Luna Plaza");
  assert.equal(r.dropoffStop, "Pudtol Market");
  assert.equal(r.runDate, "2027-03-10");
  assert.equal(r.departureAtManila, "2027-03-10 08:00");
  assert.equal(r.arrivalAtManila, "2027-03-10 09:00");
  assert.deepEqual(r.driver, { name: "Carla D.", unit: "EJ-01" });
  assert.equal(r.fareNote, "Fare: none recorded");
  assert.equal(r.footer, RECEIPT_FOOTER);
});

test("receiptAccess: owner and completed only; anyone else's is not found, an unfinished one is a conflict", () => {
  assert.equal(receiptAccess({ ownerId: "u1", userId: "u1", completed: true }), "ok");
  assert.equal(receiptAccess({ ownerId: "u1", userId: "u1", completed: false }), "not_completed");
  assert.equal(receiptAccess({ ownerId: "u1", userId: "u2", completed: true }), "not_found");
  assert.equal(receiptAccess({ ownerId: "u1", userId: "u2", completed: false }), "not_found");
  assert.equal(receiptAccess({ ownerId: null, userId: "u1", completed: true }), "not_found");
});

test("receiptSummary: one line with the route and the total", () => {
  assert.equal(
    receiptSummary(buildTripReceipt(trip())),
    "Rizal St, Luna to 18.25, 121.41, 2027-03-10 08:25. Total fare (cash): PHP 64.00.",
  );
  assert.equal(
    receiptSummary(buildReservationReceipt(reservation())),
    "Luna-Pudtol E-Jeep (To Pudtol), 2027-03-10. Boarding stop: Luna Plaza. Drop-off stop: Pudtol Market. Fare: none recorded.",
  );
});

test("driver identity: the snapshot wins over the current profile; null snapshots fall back to it", () => {
  const current = { name: "Renamed Driver", plate: "NEW 999" };
  assert.deepEqual(pickDriverIdentity({ name: "Juan Dela Cruz", plate: "ABC 123" }, current), { name: "Juan Dela Cruz", plate: "ABC 123" });
  assert.deepEqual(pickDriverIdentity({ name: null, plate: null }, current), { name: "Renamed Driver", plate: "NEW 999" });
  assert.deepEqual(pickDriverIdentity({ name: "  ", plate: "ABC 123" }, current), { name: "Renamed Driver", plate: "ABC 123" });
  assert.deepEqual(pickDriverIdentity({ name: null }, null), { name: null, plate: null });
});

test("the snapshot writer stores the short name, never the full one, and the receipt shows it unchanged", () => {
  assert.deepEqual(receiptSnapshotFields("Juan Dela Cruz", " ABC 123 "), { driverNameSnapshot: "Juan C.", plateSnapshot: "ABC 123" });
  assert.deepEqual(receiptSnapshotFields("Juan", ""), { driverNameSnapshot: "Juan", plateSnapshot: null });
  assert.deepEqual(receiptSnapshotFields(null, null), { driverNameSnapshot: null, plateSnapshot: null });
  const stored = receiptSnapshotFields("Juan Dela Cruz", "ABC 123");
  assert.equal(shortDriverName(stored.driverNameSnapshot), "Juan C.");
  // An erased driver (null snapshot and null profile name) still gives a receipt with a blank driver.
  const erased = pickDriverIdentity({ name: null, plate: null }, { name: null, plate: null });
  assert.deepEqual(buildTripReceipt(trip({ driverName: erased.name, plate: erased.plate })).driver, { name: null, plate: null, vehicleClass: "E-Trike" });
});

test("maskEmail keeps the first two letters and the domain", () => {
  assert.equal(maskEmail("juan.delacruz@gmail.com"), "ju***@gmail.com");
  assert.equal(maskEmail("ab@x.org"), "a***@x.org");
  assert.equal(maskEmail("a@x.org"), "a***@x.org");
});
