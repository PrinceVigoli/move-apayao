import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MAP_CENTER, regionFor } from "./map-region";

// regionFor moved out of components/RouteMap.tsx unchanged; these pin its
// math so every existing RouteMap caller keeps the same initial region.

test("regionFor: no points centres on the fallback, else the Apayao default, at 0.05", () => {
  assert.deepEqual(regionFor([]), { ...DEFAULT_MAP_CENTER, latitudeDelta: 0.05, longitudeDelta: 0.05 });
  assert.deepEqual(DEFAULT_MAP_CENTER, { latitude: 18.3121, longitude: 121.3214 });
  assert.deepEqual(regionFor([], { latitude: 18.4, longitude: 121.2 }), {
    latitude: 18.4,
    longitude: 121.2,
    latitudeDelta: 0.05,
    longitudeDelta: 0.05,
  });
});

test("regionFor: centre of the box, 1.6 x its span, never under 0.01", () => {
  const r = regionFor([
    { latitude: 18.3, longitude: 121.3 },
    { latitude: 18.4, longitude: 121.5 },
  ]);
  assert.ok(Math.abs(r.latitude - 18.35) < 1e-9);
  assert.ok(Math.abs(r.longitude - 121.4) < 1e-9);
  assert.ok(Math.abs(r.latitudeDelta - 0.16) < 1e-9);
  assert.ok(Math.abs(r.longitudeDelta - 0.32) < 1e-9);
  const one = regionFor([{ latitude: 18.3, longitude: 121.3 }], { latitude: 0, longitude: 0 });
  assert.deepEqual(one, { latitude: 18.3, longitude: 121.3, latitudeDelta: 0.01, longitudeDelta: 0.01 });
});
