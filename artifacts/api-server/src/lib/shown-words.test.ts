import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { LEGACY_DEFAULT_FARE_POLICY } from "./fare";
import { createPdfDocument } from "./pdf-kit";
import { buildReservationReceipt, buildTripReceipt, type Receipt } from "./receipt";
import { drawReceipt } from "./receipt-render";

/** Every text drawn on the receipt PDF, in order. */
function drawn(receipt: Receipt): string[] {
  const doc = createPdfDocument({ size: "A6", margin: 20 });
  const words: string[] = [];
  const text = doc.text.bind(doc) as (...args: unknown[]) => typeof doc;
  doc.text = ((value: string, ...rest: unknown[]) => {
    words.push(value);
    return text(value, ...rest);
  }) as typeof doc.text;
  drawReceipt(doc, receipt);
  return words;
}

const tripReceipt = (vehicleClass: string | null) =>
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
    vehicleClass,
  });

test("the receipt PDF writes the vehicle as the apps do", () => {
  const vehicle = (vehicleClass: string | null) => {
    const words = drawn(tripReceipt(vehicleClass));
    return words[words.indexOf("Vehicle") + 1];
  };
  assert.equal(vehicle("ctrike"), "C-trike");
  assert.equal(vehicle("etrike"), "E-trike");
  assert.equal(vehicle("ejeep"), "E-jeep");
  assert.equal(vehicle(null), "—");
  // The JSON keeps the word it always had: an app of before this release reads it.
  assert.equal((tripReceipt("ctrike") as { driver: { vehicleClass: string } }).driver.vehicleClass, "C-Trike");
});

test("the reservation receipt PDF is headed E-jeep; the loop keeps the name the office gave it", () => {
  const words = drawn(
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
    }),
  );
  assert.ok(words.includes("E-jeep reservation receipt"), words.join(" | "));
  assert.ok(words.includes("Luna-Pudtol E-Jeep (To Pudtol)"), words.join(" | "));
});

/** The words of the office's reports, and the API label the web page writes in its own way. */
const REPORT_WORDS = ["lib/reports/common.ts", "lib/reports/trips.ts", "lib/trip-share.ts", "lib/walk-up.ts"];

test("E-Jeep, E-Trike and C-Trike with a second capital are words of the reports only", () => {
  const root = join(import.meta.dirname, "..");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .filter((file) =>
      readFileSync(join(root, file), "utf8")
        .split(/\r?\n/)
        .some((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /\b[CE]-(Jeep|Trike)/.test(line.replace(/\/\/ .*$/, ""))),
    );
  assert.deepEqual(files.sort(), REPORT_WORDS);
});
