import test from "node:test";
import assert from "node:assert/strict";
import {
  appendCapped,
  outcomeForStatus,
  parseQueue,
  removePoints,
  toQueuePoint,
  type QueuedPoint,
} from "./location-queue-core";

const pt = (i: number): QueuedPoint => ({
  lat: 18,
  lon: 121,
  capturedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
  devicePointId: `${1_700_000_000_000 + i * 1000}:18.000000:121.000000`,
});

test("toQueuePoint builds today's devicePointId and ISO capturedAt", () => {
  const p = toQueuePoint({
    timestamp: 1_700_000_000_000.4,
    coords: { latitude: 18.123456789, longitude: 121.5, accuracy: 5, speed: 3, heading: 90 },
  });
  assert.ok(p);
  assert.equal(p.devicePointId, "1700000000000:18.123457:121.500000");
  assert.equal(p.capturedAt, "2023-11-14T22:13:20.000Z");
  assert.equal(p.isMocked, false);
});

test("toQueuePoint nulls out-of-range optional readings (speed -1) but keeps the point", () => {
  const p = toQueuePoint({
    timestamp: 1_700_000_000_000,
    coords: { latitude: 18, longitude: 121, accuracy: -1, speed: -1, heading: -1 },
  });
  assert.ok(p);
  assert.equal(p.speedMps, null);
  assert.equal(p.accuracyM, null);
  assert.equal(p.headingDegrees, null);
});

test("toQueuePoint rejects bad lat/lon/timestamp", () => {
  const ok = { latitude: 18, longitude: 121 };
  assert.equal(toQueuePoint({ timestamp: 1, coords: { ...ok, latitude: NaN } }), null);
  assert.equal(toQueuePoint({ timestamp: 1, coords: { ...ok, latitude: 91 } }), null);
  assert.equal(toQueuePoint({ timestamp: 1, coords: { ...ok, longitude: 181 } }), null);
  assert.equal(toQueuePoint({ timestamp: NaN, coords: ok }), null);
  assert.equal(toQueuePoint({ timestamp: 8.64e15 + 1, coords: ok }), null);
});

test("appendCapped drops the oldest past the cap", () => {
  const q = [pt(0), pt(1), pt(2)];
  const out = appendCapped(q, [pt(3), pt(4)], 4);
  assert.deepEqual(out.map((p) => p.devicePointId), [pt(1), pt(2), pt(3), pt(4)].map((p) => p.devicePointId));
});

test("appendCapped defaults to 6000", () => {
  const big = Array.from({ length: 6000 }, (_, i) => pt(i));
  const out = appendCapped(big, [pt(6000)]);
  assert.equal(out.length, 6000);
  assert.equal(out[0]!.devicePointId, pt(1).devicePointId);
  assert.equal(out[5999]!.devicePointId, pt(6000).devicePointId);
});

test("outcomeForStatus", () => {
  assert.equal(outcomeForStatus(200), "sent");
  assert.equal(outcomeForStatus(201), "sent");
  assert.equal(outcomeForStatus(400), "drop");
  for (const s of [401, 403, 404, 429, 500, 503]) assert.equal(outcomeForStatus(s), "keep-stop");
});

test("parseQueue tolerates corrupt storage and filters invalid points", () => {
  assert.deepEqual(parseQueue(null), []);
  assert.deepEqual(parseQueue("not json"), []);
  assert.deepEqual(parseQueue('{"a":1}'), []);
  const out = parseQueue(JSON.stringify([pt(0), { lat: 999, lon: 0 }, null]));
  assert.equal(out.length, 1);
});

test("removePoints keeps points added after the chunk was read", () => {
  const q = [pt(0), pt(1), pt(2), pt(3)];
  assert.deepEqual(removePoints(q, [pt(0), pt(1)]).map((p) => p.devicePointId), [pt(2), pt(3)].map((p) => p.devicePointId));
});
