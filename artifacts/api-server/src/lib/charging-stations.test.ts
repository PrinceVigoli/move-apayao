import assert from "node:assert/strict";
import test from "node:test";
import {
  isInsideApayao,
  sortStationsForDriver,
  stationsForClass,
} from "./charging-stations";

type Station = { name: string; lat: number; lon: number; serves: string[] };
const station = (name: string, lat: number, lon: number, serves = ["etrike"]): Station => ({
  name,
  lat,
  lon,
  serves,
});

test("isInsideApayao accepts the bounds edges", () => {
  assert.equal(isInsideApayao(17.5, 120.7), true);
  assert.equal(isInsideApayao(18.7, 121.8), true);
  assert.equal(isInsideApayao(17.5, 121.8), true);
  assert.equal(isInsideApayao(18.7, 120.7), true);
  assert.equal(isInsideApayao(18.2, 121.2), true);
});

test("isInsideApayao rejects points just outside the bounds", () => {
  assert.equal(isInsideApayao(17.4999, 121), false);
  assert.equal(isInsideApayao(18.7001, 121), false);
  assert.equal(isInsideApayao(18, 120.6999), false);
  assert.equal(isInsideApayao(18, 121.8001), false);
});

test("isInsideApayao rejects swapped lat/lon and non-finite values", () => {
  assert.equal(isInsideApayao(121.2, 18.2), false);
  assert.equal(isInsideApayao(Number.NaN, 121), false);
  assert.equal(isInsideApayao(18, Number.POSITIVE_INFINITY), false);
});

test("stationsForClass keeps only stations that serve the class", () => {
  const all = [
    station("Jeep hub", 18, 121, ["ejeep"]),
    station("Trike only", 18, 121, ["etrike"]),
    station("Shared", 18, 121, ["ejeep", "ctrike", "etrike"]),
  ];
  assert.deepEqual(
    stationsForClass(all, "ejeep").map((s) => s.name),
    ["Jeep hub", "Shared"],
  );
  assert.deepEqual(
    stationsForClass(all, "etrike").map((s) => s.name),
    ["Trike only", "Shared"],
  );
  assert.deepEqual(
    stationsForClass(all, "ctrike").map((s) => s.name),
    ["Shared"],
  );
});

test("stationsForClass with a null class shows every station", () => {
  const all = [station("A", 18, 121, ["ejeep"]), station("B", 18, 121, ["etrike"])];
  assert.equal(stationsForClass(all, null).length, 2);
});

test("sortStationsForDriver sorts nearest first with distance rounded to 0.1 km", () => {
  const origin = { lat: 18.0, lon: 121.0 };
  const far = station("Far", 18.1, 121.0); // ~11.1 km
  const near = station("Near", 18.01, 121.0); // ~1.1 km
  const mid = station("Mid", 18.05, 121.0); // ~5.6 km
  const result = sortStationsForDriver([far, near, mid], origin);
  assert.deepEqual(
    result.map((s) => s.name),
    ["Near", "Mid", "Far"],
  );
  assert.deepEqual(
    result.map((s) => s.distanceKm),
    [1.1, 5.6, 11.1],
  );
});

test("sortStationsForDriver with no origin sorts by name with null distance", () => {
  const result = sortStationsForDriver(
    [station("Zeta", 18, 121), station("alpha", 18.2, 121.1), station("Beta", 18.3, 121.2)],
    null,
  );
  assert.deepEqual(
    result.map((s) => s.name),
    ["alpha", "Beta", "Zeta"],
  );
  assert.ok(result.every((s) => s.distanceKm === null));
});

test("sortStationsForDriver breaks distance ties by name and does not mutate input", () => {
  const input = [station("B", 18.01, 121), station("A", 18.01, 121)];
  const result = sortStationsForDriver(input, { lat: 18, lon: 121 });
  assert.deepEqual(
    result.map((s) => s.name),
    ["A", "B"],
  );
  assert.deepEqual(
    input.map((s) => s.name),
    ["B", "A"],
  );
});
