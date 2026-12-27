import assert from "node:assert/strict";
import test from "node:test";
import { memoryEtrikeLiveStore, parseProgress } from "./etrike-live";

const progress = { routeId: 9, stopsVersion: 3, lastStopId: 2, lastStopAtMs: 1_000 };

test("memory store round-trips progress and Full", async () => {
  const store = memoryEtrikeLiveStore();
  assert.equal(await store.getProgress("d1"), null);
  assert.equal(await store.getFull("d1"), false);
  await store.setProgress("d1", progress);
  await store.setFull("d1", true);
  assert.deepEqual(await store.getProgress("d1"), progress);
  assert.equal(await store.getFull("d1"), true);
  assert.equal(await store.getProgress("d2"), null);
  await store.setFull("d1", false);
  assert.equal(await store.getFull("d1"), false);
});

test("memory store hands out copies, not the stored object", async () => {
  const store = memoryEtrikeLiveStore();
  const p = { ...progress };
  await store.setProgress("d1", p);
  p.lastStopId = 99;
  const read = await store.getProgress("d1");
  read!.lastStopAtMs = 0;
  assert.deepEqual(await store.getProgress("d1"), progress);
});

test("clear removes progress and Full", async () => {
  const store = memoryEtrikeLiveStore();
  await store.setProgress("d1", progress);
  await store.setFull("d1", true);
  await store.setProgress("d2", progress);
  await store.clear("d1");
  assert.equal(await store.getProgress("d1"), null);
  assert.equal(await store.getFull("d1"), false);
  assert.deepEqual(await store.getProgress("d2"), progress);
});

test("stored progress keeps every note, also one from before the way-back notes", () => {
  const onTheWay = { ...progress, seen: { lat: 18, lon: 121, atMs: 2_000 }, wasFull: true as const, unsure: true as const, newestAtMs: 3_000,
    startedAt: { lat: 18.1, lon: 121.1, nearMs: 800, atMs: 1_000 },
    openWay: { lastStopId: 1, lastStopAtMs: 900, wasFull: true as const, fromM: 610, farthestM: 600, leftM: { least: 580, most: 600, shared: true as const },
      farthest: { lat: 18.1, lon: 121.1, atMs: 1_000, leftM: 600, over: true as const } } };
  const back = { leftM: { least: 340, most: 420 }, nearestM: 300, atLast: true as const, away: true as const };
  for (const wayBack of [back, { ...back, leftM: { least: 800, most: 800, past: true as const }, pastThem: true as const }, { turned: true as const }]) {
    assert.deepEqual(parseProgress(JSON.stringify({ ...onTheWay, wayBack })), { ...onTheWay, wayBack });
  }
  assert.deepEqual(parseProgress(JSON.stringify(progress)), progress);
  // The notes of a version that was never released are dropped, the rest stays.
  assert.deepEqual(parseProgress(JSON.stringify({ ...onTheWay, away: true, nearestNextM: 340 })), onTheWay);
  assert.equal(parseProgress("not json"), null);
  assert.equal(parseProgress(null), null);
});

const REDIS_URL = process.env.REDIS_URL;
const skipRedis = REDIS_URL ? false : "REDIS_URL is not set";

test("redis store keeps both keys for 12 hours and clear removes them", { skip: skipRedis }, async () => {
  const { getRedis } = await import("./redis");
  const { ETRIKE_LIVE_TTL_SECONDS, redisEtrikeLiveStore } = await import("./etrike-live");
  const store = redisEtrikeLiveStore();
  const id = `live-test-${process.pid}-${Date.now()}`;
  try {
    const onTheWay = { ...progress, seen: { lat: 18, lon: 121, atMs: 2_000 }, wasFull: true as const, unsure: true as const, newestAtMs: 3_000,
      wayBack: { turned: true as const }, openWay: { lastStopId: 1, lastStopAtMs: 900, farthestM: 600 } };
    await store.setProgress(id, onTheWay);
    assert.deepEqual(await store.getProgress(id), onTheWay, "nothing that is remembered gets lost");
    await store.setProgress(id, progress);
    await store.setFull(id, true);
    assert.deepEqual(await store.getProgress(id), progress);
    assert.equal(await store.getFull(id), true);
    assert.equal(await getRedis().get(`etrike:full:${id}`), "1");
    for (const key of [`etrike:progress:${id}`, `etrike:full:${id}`]) {
      const ttl = await getRedis().ttl(key);
      assert.ok(ttl > ETRIKE_LIVE_TTL_SECONDS - 60 && ttl <= ETRIKE_LIVE_TTL_SECONDS, `${key} ttl ${ttl}`);
    }
    await store.setFull(id, false);
    assert.equal(await store.getFull(id), false);
    await getRedis().set(`etrike:progress:${id}`, "not json", "EX", 60);
    assert.equal(await store.getProgress(id), null);
    await store.setProgress(id, progress);
    await store.setFull(id, true);
    await store.clear(id);
    assert.equal(await getRedis().exists(`etrike:progress:${id}`, `etrike:full:${id}`), 0);
  } finally {
    await getRedis().del(`etrike:progress:${id}`, `etrike:full:${id}`);
  }
});
