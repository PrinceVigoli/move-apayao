import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { batchCaptureTime, classifyPoint, runsForCaptures, tripForCapture, type CaptureTrip } from "./location-batch";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const at = (iso: string) => new Date(iso);
const HOUR = 60 * 60 * 1000;

// Race review C5 / final review B-I4: batch clock-skew correction.
test("batchCaptureTime corrects a phone clock 10 minutes fast so its points are kept", () => {
  const fast = 10 * 60_000;
  const capturedDevice = new Date(NOW.getTime() - 60_000 + fast).toISOString(); // 1 min ago, device clock
  const sentDevice = new Date(NOW.getTime() + fast).toISOString();
  // Without sentAt (old build) the point looks 9 minutes in the future and is dropped.
  assert.equal(classifyPoint(batchCaptureTime(capturedDevice, undefined, NOW), NOW), "discard");
  const corrected = batchCaptureTime(capturedDevice, sentDevice, NOW);
  assert.equal(corrected.toISOString(), new Date(NOW.getTime() - 60_000).toISOString());
  assert.equal(classifyPoint(corrected, NOW), "ok");
});

test("batchCaptureTime leaves times alone within the skew tolerance or with a bad sentAt", () => {
  const captured = new Date(NOW.getTime() - 5_000).toISOString();
  assert.equal(batchCaptureTime(captured, new Date(NOW.getTime() + 30_000).toISOString(), NOW).toISOString(), captured);
  assert.equal(batchCaptureTime(captured, "not a date", NOW).toISOString(), captured);
});

test("the batch route accepts an optional sentAt and corrects with it", () => {
  const src = readFileSync(new URL("../routes/drivers.ts", import.meta.url), "utf8");
  assert.match(src, /sentAt: z\.string\(\)\.datetime\(\)\.optional\(\)/);
  assert.match(src, /batchCaptureTime\(point\.capturedAt, parsed\.data\.sentAt, now\)/);
});

test("classifyPoint keeps points up to 24 h old and discards older ones", () => {
  assert.equal(classifyPoint(new Date(NOW.getTime() - 24 * HOUR), NOW), "ok");
  assert.equal(classifyPoint(new Date(NOW.getTime() - 24 * HOUR - 1), NOW), "discard");
});

test("classifyPoint keeps points up to 5 min in the future and discards later ones", () => {
  assert.equal(classifyPoint(new Date(NOW.getTime() + 5 * 60_000), NOW), "ok");
  assert.equal(classifyPoint(new Date(NOW.getTime() + 5 * 60_000 + 1), NOW), "discard");
});

const trips: CaptureTrip[] = [
  { id: 1, acceptedAt: at("2026-12-15T08:00:00Z"), startedAt: at("2026-12-15T08:10:00Z"), completedAt: at("2026-12-15T08:40:00Z") },
  { id: 2, acceptedAt: at("2026-12-15T09:00:00Z"), startedAt: null, completedAt: at("2026-12-15T09:30:00Z") },
  { id: 3, acceptedAt: at("2026-12-15T11:00:00Z"), startedAt: at("2026-12-15T11:05:00Z"), completedAt: null },
];

test("tripForCapture returns null before any trip", () => {
  assert.equal(tripForCapture(trips, at("2026-12-15T07:00:00Z"), NOW), null);
});

test("tripForCapture finds the trip whose window contains the capture", () => {
  assert.equal(tripForCapture(trips, at("2026-12-15T08:20:00Z"), NOW)?.id, 1);
});

test("tripForCapture uses started_at, not accepted_at, when both exist", () => {
  assert.equal(tripForCapture(trips, at("2026-12-15T08:05:00Z"), NOW), null);
});

test("tripForCapture uses accepted_at when started_at is null", () => {
  assert.equal(tripForCapture(trips, at("2026-12-15T09:05:00Z"), NOW)?.id, 2);
});

test("tripForCapture returns null in the gap between two trips", () => {
  assert.equal(tripForCapture(trips, at("2026-12-15T10:00:00Z"), NOW), null);
});

test("tripForCapture treats a trip with no completed_at as active until now", () => {
  assert.equal(tripForCapture(trips, at("2026-12-15T11:50:00Z"), NOW)?.id, 3);
  assert.equal(tripForCapture(trips, at("2026-12-15T12:04:00Z"), NOW), null);
});

test("tripForCapture ignores a trip with no start or accept time", () => {
  assert.equal(
    tripForCapture([{ id: 9, acceptedAt: null, startedAt: null, completedAt: null }], at("2026-12-15T11:00:00Z"), NOW),
    null,
  );
});

test("runsForCaptures returns each completed run holding a capture once", () => {
  const runs = [
    { id: 10, status: "completed", startedAt: at("2026-12-15T06:00:00Z"), endedAt: at("2026-12-15T07:00:00Z") },
    { id: 11, status: "completed", startedAt: at("2026-12-15T07:30:00Z"), endedAt: at("2026-12-15T08:30:00Z") },
    { id: 12, status: "on_route", startedAt: at("2026-12-15T09:00:00Z"), endedAt: null },
  ];
  const ids = runsForCaptures(runs, [
    at("2026-12-15T06:10:00Z"),
    at("2026-12-15T06:20:00Z"),
    at("2026-12-15T07:10:00Z"),
    at("2026-12-15T09:10:00Z"),
  ]);
  assert.deepEqual(ids, [10]);
});
