import assert from "node:assert/strict";
import { test } from "node:test";
import type { EtrikeStop } from "@workspace/api-client-react";
import {
  besidesName,
  ctrikeVehiclePins,
  etrikeStopPins,
  etrikeVehiclePins,
  stopNumberText,
  vehicleBadge,
  withSelected,
  type MapVehiclePin,
} from "./map-pins";
import { VEHICLE_PINS } from "./map-tokens";

const stop = (o: Partial<EtrikeStop>): EtrikeStop => ({ id: 1, name: "Plaza", sequence: 1, lat: 18.1, lon: 121.1, isEnd: false, directionLabel: "towards Luna", waitingCount: 0, ...o });

test("etrikeStopPins: says nothing about people waiting when it is not known", () => {
  const [pin] = etrikeStopPins([{ ...stop({ id: 1, name: "School" }), waitingCount: null }], null);
  assert.equal(pin!.badge, "");
  assert.match(pin!.accessibilityLabel, /^School/);
  assert.doesNotMatch(pin!.accessibilityLabel, /waiting/);
});

test("etrikeStopPins", () => {
  const pins = etrikeStopPins([stop({ id: 1, waitingCount: 3 }), stop({ id: 2, name: "School" })], 2);
  assert.deepEqual(pins.map((p) => [p.id, p.badge, p.selected, p.latitude, p.longitude]),
    [[1, "3 waiting", false, 18.1, 121.1], [2, "", true, 18.1, 121.1]]);
  assert.deepEqual(pins.map((p) => p.accessibilityLabel),
    ["Plaza, towards Luna, 3 waiting", "School, towards Luna, nobody waiting"]);
});

test("etrikeVehiclePins", () => {
  const v = { lat: 18, lon: 121, lastStopId: null, etas: [] };
  const pins = etrikeVehiclePins([
    { ...v, id: 7, plateNumber: "AB 123", full: false }, { ...v, id: 8, plateNumber: null, full: true },
    { ...v, id: 9, plateNumber: "CD 456", full: true }, { ...v, id: 10, plateNumber: null, full: false },
  ]);
  assert.deepEqual(pins.map((p) => [p.id, p.kind, p.label, p.accessibilityLabel]), [
    ["etrike-7", "etrike", "AB 123", "E-trike AB 123"], ["etrike-8", "etrike", "E-trike · Full", "E-trike, full"],
    ["etrike-9", "etrike", "CD 456 · Full", "E-trike CD 456, full"], ["etrike-10", "etrike", "E-trike", "E-trike"]]);
});

test("ctrikeVehiclePins skips missing coordinates and non-c-trikes", () => {
  const d = { vehicleType: "c-trike", isAvailable: true, rating: 5, isNewDriver: false, distanceKm: 1, currentLat: 18, currentLon: 121 };
  const pins = ctrikeVehiclePins([
    { ...d, userId: "a", serviceClass: "ctrike" }, { ...d, userId: "b", serviceClass: "etrike" },
    { ...d, userId: "c", serviceClass: "ctrike", currentLat: null },
  ]);
  assert.deepEqual(pins.map((p) => [p.id, p.kind, p.label]), [["a", "ctrike", "Available c-trike"]]);
});

test("only the ride whose card is open is marked, and nothing else about it changes", () => {
  const pin = (id: string): MapVehiclePin => ({ id, latitude: 18, longitude: 121, kind: "ctrike", label: "c", accessibilityLabel: "c" });
  const pins = [pin("a"), pin("b"), pin("c")];
  assert.deepEqual(withSelected(pins, "b"), [pin("a"), { ...pin("b"), selected: true }, pin("c")]);
  // No card open, or its ride has left the map.
  for (const id of [null, undefined, "gone"]) assert.deepEqual(withSelected(pins, id), pins);
});

test("stops are numbered in driving order, with the line's colour", () => {
  const pins = etrikeStopPins([stop({ id: 40, sequence: 1 }), stop({ id: 12, sequence: 2 }), stop({ id: 7, sequence: 3 })], 12);
  assert.deepEqual(pins.map((p) => [p.id, p.number, p.line]), [[40, 1, "etrike"], [12, 2, "etrike"], [7, 3, "etrike"]]);
  assert.deepEqual(pins.map(stopNumberText), ["1", "2", "3"]);
  assert.equal(stopNumberText({ number: null }), "");
});

test("a full vehicle says so in words, not only in colour", () => {
  const v = { lat: 18, lon: 121, lastStopId: null, etas: [], plateNumber: null };
  const pins = etrikeVehiclePins([{ ...v, id: 1, full: true }, { ...v, id: 2, full: false }]);
  assert.deepEqual(pins.map(vehicleBadge), ["Full", ""]);
  const jeep: MapVehiclePin = { id: "j", latitude: 18, longitude: 121, kind: "ejeep", label: "", accessibilityLabel: "" };
  assert.equal(vehicleBadge(jeep), "");
  assert.equal(vehicleBadge({ ...jeep, full: true }), "Full");
});

test("e-jeep amber, e-trike blue, c-trike green", () => {
  assert.equal(VEHICLE_PINS.ejeep.fill, "#FFB020");
  assert.equal(VEHICLE_PINS.etrike.fill, "#1D4F8C");
  assert.equal(VEHICLE_PINS.ctrike.fill, "#1B5E3A");
});

test("a bubble has the name first, then what else the pin says", () => {
  assert.equal(besidesName("Luna Plaza, Northbound, 3 waiting", "Luna Plaza"), "Northbound, 3 waiting");
  assert.equal(besidesName("Payanan, e-jeep stop", "Payanan"), "E-jeep stop");
  assert.equal(besidesName("Luna Plaza terminal, 3 trikes waiting", "Luna Plaza"), "Terminal, 3 trikes waiting");
  assert.equal(besidesName("Luna Plaza", "Luna Plaza"), undefined);
  assert.equal(besidesName(undefined, "Luna Plaza"), undefined);
});

test("the bubble of an e-trike has its plate first, and says nothing twice", () => {
  const v = { lat: 18, lon: 121, lastStopId: null, etas: [] };
  const pins = etrikeVehiclePins([
    { ...v, id: 1, plateNumber: "ABC 123", full: true }, { ...v, id: 2, plateNumber: "ABC 123", full: false },
    { ...v, id: 3, plateNumber: null, full: true }, { ...v, id: 4, plateNumber: null, full: false },
  ]);
  assert.deepEqual(pins.map((pin) => [pin.label, besidesName(pin.accessibilityLabel, pin.label)]), [
    ["ABC 123 · Full", "E-trike"], ["ABC 123", "E-trike"], ["E-trike · Full", undefined], ["E-trike", undefined]]);
  // A stop with such a dot in its name still loses only its name.
  assert.equal(besidesName("Luna · Plaza, towards Luna, 3 waiting", "Luna · Plaza"), "Towards Luna, 3 waiting");
});
