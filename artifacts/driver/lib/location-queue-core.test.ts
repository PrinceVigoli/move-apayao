import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  appendCapped,
  batchBody,
  capturedBefore,
  outcomeForStatus,
  QUEUE_KEY,
  SESSION_ENDED_KEY,
  createQueueStore,
  jwtSubject,
  parseEnvelope,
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

test("appendCapped: points that Android hands over again are kept once, and push nothing out", () => {
  // An hour without signal, then ten minutes on a silent line: each task run gets the points of all runs before it.
  const at = (from: number, count: number) => Array.from({ length: count }, (_, i) => pt(from + i));
  let queue = at(0, 720);
  for (let run = 1; run <= 120; run++) queue = appendCapped(queue, at(720, run));
  assert.deepEqual(queue, at(0, 840));
  assert.deepEqual(appendCapped([], [pt(1), pt(1), pt(2)]), [pt(1), pt(2)], "also twice in one run");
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

test("parseEnvelope tolerates corrupt storage and filters invalid points", () => {
  assert.equal(parseEnvelope(null), null);
  assert.equal(parseEnvelope("not json"), null);
  assert.equal(parseEnvelope('{"a":1}'), null);
  const env = parseEnvelope(JSON.stringify({ ownerId: "u1", points: [pt(0), { lat: 999, lon: 0 }, null] }));
  assert.equal(env?.ownerId, "u1");
  assert.equal(env?.points.length, 1);
});

test("parseEnvelope rejects an untagged (old-format) queue", () => {
  assert.equal(parseEnvelope(JSON.stringify([pt(0), pt(1)])), null);
  assert.equal(parseEnvelope(JSON.stringify({ points: [pt(0)] })), null);
  assert.equal(parseEnvelope(JSON.stringify({ ownerId: "", points: [pt(0)] })), null);
});

test("jwtSubject reads sub from a JWT payload and survives junk", () => {
  const payload = Buffer.from(JSON.stringify({ sub: "user-1", role: "driver" })).toString("base64url");
  assert.equal(jwtSubject(`h.${payload}.s`), "user-1");
  assert.equal(jwtSubject("garbage"), null);
  assert.equal(jwtSubject(null), null);
  assert.equal(jwtSubject(`h.${Buffer.from("{}").toString("base64url")}.s`), null);
});

function fakeStorage(initial?: string) {
  const m = new Map<string, string>(initial ? [[QUEUE_KEY, initial]] : []);
  return {
    m,
    getItem: async (k: string) => m.get(k) ?? null,
    setItem: async (k: string, v: string) => void m.set(k, v),
    removeItem: async (k: string) => void m.delete(k),
  };
}
const ids = (ps: QueuedPoint[]) => ps.map((p) => p.devicePointId);

test("store: enqueue with nobody signed in persists nothing", async () => {
  const st = fakeStorage();
  const store = createQueueStore(st, async () => null);
  await store.enqueue([pt(0)]);
  assert.equal(st.m.size, 0);
});

test("store: enqueue tags the owner, and keeps working with an expired token (owner from stored session)", async () => {
  const st = fakeStorage();
  const store = createQueueStore(st, async () => "u1");
  await store.enqueue([pt(0)]);
  await store.enqueue([pt(1)]);
  assert.equal(parseEnvelope(st.m.get(QUEUE_KEY) ?? null)?.ownerId, "u1");
  assert.deepEqual(ids((await store.peek(200))!.chunk), ids([pt(0), pt(1)]));
});

test("store: another user's points are discarded, never uploaded", async () => {
  const st = fakeStorage(JSON.stringify({ ownerId: "u1", points: [pt(0)] }));
  const store = createQueueStore(st, async () => "u2");
  assert.deepEqual((await store.peek(200))!.chunk, []);
  assert.equal(st.m.has(QUEUE_KEY), false);
  await store.enqueue([pt(1)]);
  assert.deepEqual(ids(parseEnvelope(st.m.get(QUEUE_KEY) ?? null)!.points), ids([pt(1)]));
});

test("store: an untagged legacy queue is dropped", async () => {
  const st = fakeStorage(JSON.stringify([pt(0)]));
  const store = createQueueStore(st, async () => "u1");
  assert.deepEqual((await store.peek(200))!.chunk, []);
  assert.equal(st.m.has(QUEUE_KEY), false);
});

test("store: sign-out clear cannot be undone by an enqueue already in progress", async () => {
  const st = fakeStorage(JSON.stringify({ ownerId: "u1", points: [pt(0)] }));
  let owner: string | null = "u1";
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  // The enqueue is mid-flight (waiting on its owner lookup) when sign-out happens.
  const store = createQueueStore(st, async () => {
    await gate;
    return owner;
  });
  const pending = store.enqueue([pt(1)]);
  owner = null; // sign-out removes the owner, then clears through the lock
  const cleared = store.clear();
  release();
  await Promise.all([pending, cleared]);
  assert.equal(st.m.has(QUEUE_KEY), false);
});

test("store: remove only touches the queue of the owner that uploaded", async () => {
  const st = fakeStorage(JSON.stringify({ ownerId: "u2", points: [pt(0)] }));
  const store = createQueueStore(st, async () => "u2");
  await store.remove("u1", [pt(0)]);
  assert.equal(parseEnvelope(st.m.get(QUEUE_KEY) ?? null)?.points.length, 1);
  await store.remove("u2", [pt(0)]);
  assert.equal(st.m.has(QUEUE_KEY), false);
});

test("capturedBefore keeps points up to an involuntary sign-out and drops later ones", () => {
  const ended = pt(1).capturedAt;
  assert.deepEqual(ids(capturedBefore([pt(0), pt(1), pt(2)], ended)), ids([pt(0), pt(1)]));
  assert.deepEqual(ids(capturedBefore([pt(0), pt(2)], null)), ids([pt(0), pt(2)]));
  assert.deepEqual(ids(capturedBefore([pt(0)], "not a date")), ids([pt(0)]));
});

test("store: after an involuntary sign-out, queued points stay but later fixes are not recorded", async () => {
  const st = fakeStorage(JSON.stringify({ ownerId: "u1", points: [pt(0), pt(1)] }));
  st.m.set(SESSION_ENDED_KEY, pt(1).capturedAt);
  const store = createQueueStore(st, async () => "u1");
  await store.enqueue([pt(2), pt(3)]);
  assert.deepEqual(ids(parseEnvelope(st.m.get(QUEUE_KEY) ?? null)!.points), ids([pt(0), pt(1)]));
  // Anything captured later that reached storage anyway is pruned on read.
  st.m.set(QUEUE_KEY, JSON.stringify({ ownerId: "u1", points: [pt(0), pt(5)] }));
  assert.deepEqual(ids((await store.peek(10))!.chunk), ids([pt(0)]));
  // The same driver signs in again (the marker is cleared): recording resumes,
  // and the pruned point does not come back.
  st.m.delete(SESSION_ENDED_KEY);
  await store.enqueue([pt(6)]);
  assert.deepEqual(ids((await store.peek(10))!.chunk), ids([pt(0), pt(6)]));
});

// Race review C5 / final review B-I4.
test("batchBody sends the device clock at send as sentAt", () => {
  const now = new Date("2026-12-17T03:00:00.000Z");
  assert.deepEqual(batchBody([pt(0)], now), { points: [pt(0)], sentAt: "2026-12-17T03:00:00.000Z" });
  const src = readFileSync(new URL("./location-queue.ts", import.meta.url), "utf8");
  assert.match(src, /body: JSON\.stringify\(batchBody\(chunk\)\)/);
});

test("removePoints keeps points added after the chunk was read", () => {
  const q = [pt(0), pt(1), pt(2), pt(3)];
  assert.deepEqual(removePoints(q, [pt(0), pt(1)]).map((p) => p.devicePointId), [pt(2), pt(3)].map((p) => p.devicePointId));
});
