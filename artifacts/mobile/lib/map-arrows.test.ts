import assert from "node:assert/strict";
import { test } from "node:test";
import { arrowPoints, arrowShape, metresPerDp } from "./map-arrows";

const M_LAT = (Math.PI / 180) * 6_371_000;
const at = (east: number, north: number) => ({
  latitude: 18.2 + north / M_LAT,
  longitude: 121.37 + east / (M_LAT * Math.cos((18.2 * Math.PI) / 180)),
});
const east = (p: { longitude: number }) =>
  Math.round((p.longitude - 121.37) * M_LAT * Math.cos((18.2 * Math.PI) / 180));

test("one arrow every 600 m, away from the ends", () => {
  const arrows = arrowPoints([at(0, 0), at(1000, 0), at(1800, 0)], 600, 24);
  assert.deepEqual(arrows.map(east), [300, 900, 1500]);
  assert.ok(arrows.every((a) => Math.abs(a.bearing - 90) < 0.1));
});

test("never more than the most allowed; then they spread out", () => {
  const arrows = arrowPoints([at(0, 0), at(28_400, 0)], 600, 24);
  assert.equal(arrows.length, 24);
  const gap = east(arrows[1]!) - east(arrows[0]!);
  assert.ok(Math.abs(gap - 28_400 / 24) <= 2, String(gap));
});

test("arrows point the way the vehicle drives", () => {
  const bearing = (to: { latitude: number; longitude: number }) => arrowPoints([at(0, 0), to], 600, 24)[0]!.bearing;
  assert.ok(Math.abs(bearing(at(0, 700)) - 0) < 0.1);
  assert.ok(Math.abs(bearing(at(700, 700)) - 45) < 0.2);
  assert.ok(Math.abs(bearing(at(0, -700)) - 180) < 0.1);
  assert.ok(Math.abs(bearing(at(-700, 0)) - 270) < 0.1);
  // Around a corner each arrow follows its own part of the road.
  const corner = arrowPoints([at(0, 0), at(600, 0), at(600, 600)], 600, 24);
  assert.deepEqual(corner.map((a) => Math.round(a.bearing) % 360), [90, 0]);
});

test("an arrow is drawn around its place, with its tip ahead", () => {
  const north = (p: { latitude: number }) => (p.latitude - 18.2) * M_LAT;
  const up = arrowShape({ ...at(0, 0), bearing: 0 }, 10);
  assert.equal(up.length, 4);
  const [tip, right, notch, left] = up;
  assert.ok(north(tip!) > 60 && Math.abs(east(tip!)) <= 1);
  assert.ok(north(right!) < -50 && east(right!) > 40);
  assert.ok(north(notch!) < 0 && north(notch!) > north(right!));
  assert.equal(east(left!), -east(right!));
  // To the east: the tip is east, and the right side is south.
  const [ahead, side] = arrowShape({ ...at(0, 0), bearing: 90 }, 10);
  assert.ok(east(ahead!) > 60 && Math.abs(north(ahead!)) <= 1);
  assert.ok(north(side!) < -40 && east(side!) < -50);
});

test("the ground under one dp halves with every zoom step", () => {
  // 256 dp show the whole world at zoom 0.
  assert.ok(Math.abs(metresPerDp(0, 0) - 156_367) < 200);
  assert.ok(Math.abs(metresPerDp(15, 18.2) - metresPerDp(14, 18.2) / 2) < 1e-9);
  assert.ok(Math.abs(metresPerDp(14, 18.2) - 9.07) < 0.03);
});

test("a short line gets one arrow; no line gets none", () => {
  assert.equal(arrowPoints([at(0, 0), at(250, 0)], 600, 24).length, 1);
  assert.deepEqual(arrowPoints([], 600, 24), []);
  assert.deepEqual(arrowPoints([at(0, 0)], 600, 24), []);
  assert.deepEqual(arrowPoints([at(0, 0), at(0, 0)], 600, 24), []);
});
