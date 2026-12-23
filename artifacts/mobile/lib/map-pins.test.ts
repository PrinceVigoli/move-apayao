import assert from "node:assert/strict";
import { test } from "node:test";
import type { EtrikeStop } from "@workspace/api-client-react";
import { ctrikeVehiclePins, etrikeStopPins, etrikeVehiclePins } from "./map-pins";

const stop = (o: Partial<EtrikeStop>): EtrikeStop => ({ id: 1, name: "Plaza", sequence: 1, lat: 18.1, lon: 121.1, isEnd: false, directionLabel: "towards Luna", waitingCount: 0, ...o });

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
