import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { LEGACY_DEFAULT_FARE_POLICY } from "./fare";
import { createPdfDocument } from "./pdf-kit";
import { buildReservationReceipt, buildTripReceipt, type Receipt } from "./receipt";
import { drawReceipt, writeReceiptPdf } from "./receipt-render";

async function pdf(receipt: Receipt): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (c: Buffer) => chunks.push(c));
  await writeReceiptPdf(receipt, out);
  return Buffer.concat(chunks);
}

const pages = (file: Buffer): number => (file.toString("latin1").match(/\/Type \/Page\b(?!s)/g) ?? []).length;

const tripReceipt = (over: Partial<Parameters<typeof buildTripReceipt>[0]> = {}) =>
  buildTripReceipt({
    id: 42,
    passengerName: "Maria Santos",
    startedAt: new Date("2027-03-10T00:05:00Z"),
    completedAt: new Date("2027-03-10T00:25:00Z"),
    pickupAddress: "Rizal St, Luna",
    dropoffAddress: "Municipal Hall, Pudtol",
    pickupTerminalName: null,
    pickupLat: 18.3,
    pickupLon: 121.37,
    dropoffLat: 18.24,
    dropoffLon: 121.41,
    distanceKm: 3,
    pickupLegKm: null,
    passengerCount: 2,
    fareAmount: 74,
    policy: LEGACY_DEFAULT_FARE_POLICY,
    driverName: "Juan Dela Cruz",
    plate: "ABC 123",
    vehicleClass: "etrike",
    ...over,
  });

test("a trip receipt is a one-page A6 PDF", async () => {
  const file = await pdf(tripReceipt());
  assert.equal(file.subarray(0, 5).toString(), "%PDF-");
  assert.ok(file.toString("latin1").trimEnd().endsWith("%%EOF"));
  assert.equal(pages(file), 1);
  // A6 portrait: 297.64 x 419.53 points.
  assert.match(file.toString("latin1"), /\/MediaBox \[0 0 297\.6\d* 419\.5\d*\]/);
});

test("missing distance, missing fare and a long address still give one page", async () => {
  const long = "Purok 7, Barangay Some Very Long Name ".repeat(20);
  const file = await pdf(tripReceipt({ distanceKm: null, fareAmount: null, pickupAddress: long, dropoffAddress: long }));
  assert.equal(pages(file), 1);
});

test("a fare with every line (extra passengers, top-up, other) fits one page", async () => {
  const file = await pdf(
    tripReceipt({ distanceKm: 0.2, passengerCount: 3, fareAmount: 100, policy: { ...LEGACY_DEFAULT_FARE_POLICY, minimumFare: 50 } }),
  );
  assert.equal(pages(file), 1);
});

test("the driver-to-pickup line fits one page: with every other line, and with long addresses", async () => {
  const policy = { ...LEGACY_DEFAULT_FARE_POLICY, minimumFare: 80 };
  const every = tripReceipt({ distanceKm: 0.2, pickupLegKm: 0.3, passengerCount: 3, fareAmount: 100, policy });
  assert.equal(every.fare.lines.length, 6);
  assert.equal(pages(await pdf(every)), 1);
  const long = "Purok 7, Barangay Some Very Long Name ".repeat(20);
  const explained = { distanceKm: 0.2, pickupLegKm: 0.3, passengerCount: 3, fareAmount: 80, policy };
  assert.equal(pages(await pdf(tripReceipt({ ...explained, pickupAddress: long, dropoffAddress: long }))), 1);
});

const reservationReceipt = () =>
  buildReservationReceipt({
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
  });

test("a reservation receipt is a one-page PDF", async () => {
  const file = await pdf(reservationReceipt());
  assert.equal(file.subarray(0, 5).toString(), "%PDF-");
  assert.equal(pages(file), 1);
});

test("a reservation receipt says that its date and times are the trip's, beside the passenger's own stops", (t) => {
  const receipt = reservationReceipt();
  const doc = createPdfDocument({ size: "A6", margin: 20, info: { Title: "Test" } });
  const text = t.mock.method(doc, "text");
  drawReceipt(doc, receipt);
  const drawn = text.mock.calls.map((call) => call.arguments[0]);
  assert.deepEqual(drawn.slice(drawn.indexOf("Loop") + 2, drawn.indexOf("Driver")), [
    "Trip date", receipt.runDate, "Trip start", receipt.departureAtManila, "Trip end", receipt.arrivalAtManila,
    "Boarding stop", "Luna Plaza", "Drop-off stop", "Pudtol Market",
  ]);
});

test("characters the standard fonts lack do not break the PDF", async () => {
  const file = await pdf(tripReceipt({ passengerName: "Maria 😀 Santos", pickupAddress: "Calle Ñandú ☃" }));
  assert.equal(pages(file), 1);
});
