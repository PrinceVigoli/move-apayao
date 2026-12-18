import assert from "node:assert/strict";
import test from "node:test";
import { computeTrailDistance, type TrailPoint } from "./trail-distance";

const T0 = new Date("2026-12-15T00:00:00.000Z");
const WINDOW_END = new Date(T0.getTime() + 30 * 60_000);
const LON = 121;

const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
const pt = (i: number, lat: number, lon = LON, extra: Partial<TrailPoint> = {}): TrailPoint => ({
  lat,
  lon,
  capturedAt: at(i * 15),
  accuracyM: 5,
  isMocked: false,
  ...extra,
});
const line = (n = 121): TrailPoint[] => Array.from({ length: n }, (_, i) => pt(i, 18 + i * 0.001));
const near = (actual: number | null, expected: number, tolerance: number) => {
  assert.notEqual(actual, null);
  assert.ok(Math.abs(actual! - expected) / expected <= tolerance, `${actual} not within ${tolerance} of ${expected}`);
};

test("straight line", () => {
  const r = computeTrailDistance(line(), T0, WINDOW_END);
  near(r.distanceKm, 13.34, 0.01);
  assert.equal(r.source, "gps");
  assert.equal(r.keptPoints, 121);
});

test("gps jump ignored", () => {
  const base = computeTrailDistance(line(), T0, WINDOW_END);
  const pts = line();
  pts[60] = pt(60, 18 + 60 * 0.001, LON + 0.02);
  const r = computeTrailDistance(pts, T0, WINDOW_END);
  near(r.distanceKm, base.distanceKm!, 0.01);
  assert.equal(r.source, "gps");
});

test("parked jitter adds about nothing", () => {
  const pts = Array.from({ length: 121 }, (_, i) =>
    pt(i, 18 + (i % 2 === 0 ? 0.00003 : -0.00003), LON + (i % 3 === 0 ? 0.00003 : -0.00003)),
  );
  const r = computeTrailDistance(pts, T0, WINDOW_END);
  assert.ok(r.distanceKm !== null && r.distanceKm < 0.05);
  assert.equal(r.source, "gps");
});

test("slow creep accumulates", () => {
  const pts = Array.from({ length: 121 }, (_, i) => pt(i, 18 + (i * 4) / 111_195));
  near(computeTrailDistance(pts, T0, WINDOW_END).distanceKm, 0.48, 0.15);
});

test("inaccurate and mocked dropped", () => {
  const clean = computeTrailDistance(line(), T0, WINDOW_END);
  const pts = line().map((p, i) =>
    i % 2 === 1 ? { ...p, ...(i % 4 === 1 ? { accuracyM: 80 } : { isMocked: true }) } : p,
  );
  const r = computeTrailDistance(pts, T0, WINDOW_END);
  assert.equal(r.keptPoints, 61);
  near(r.distanceKm, clean.distanceKm!, 0.01);
  const allBad = line().map((p) => ({ ...p, accuracyM: 80 }));
  assert.deepEqual(computeTrailDistance(allBad, T0, WINDOW_END), {
    distanceKm: null,
    source: "no_gps",
    keptPoints: 0,
  });
});

test("too few points", () => {
  const r = computeTrailDistance(line(9), T0, WINDOW_END);
  assert.equal(r.distanceKm, null);
  assert.equal(r.source, "no_gps");
});

test("gap gives partial", () => {
  const pts = line().filter((_, i) => i < 40 || i > 60);
  const r = computeTrailDistance(pts, T0, WINDOW_END);
  assert.equal(r.source, "gps_partial");
  assert.notEqual(r.distanceKm, null);
});

test("short span gives partial", () => {
  const r = computeTrailDistance(line(81), T0, WINDOW_END);
  assert.equal(r.source, "gps_partial");
  assert.notEqual(r.distanceKm, null);
});
