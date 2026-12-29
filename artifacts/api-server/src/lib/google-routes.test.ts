import assert from "node:assert/strict";
import test from "node:test";
import { computeDrivingLegs, computeStraightLineRoute } from "./google-routes";
import { decodePolyline, encodePolyline } from "./road-match";

test("ordered loop stops are not auto-closed into a triangle", () => {
  const route = computeStraightLineRoute([
    { lat: 0, lon: 0 },
    { lat: 0, lon: 1 },
    { lat: 1, lon: 1 },
  ]);

  // Two one-degree legs are roughly 222.4 km. Adding a final implicit leg
  // back to the first stop would be roughly 379.6 km and recreate the bug.
  assert.ok(route.distanceKm > 222 && route.distanceKm < 223);
  assert.equal(route.encodedPolyline, null);
  assert.equal(route.source, "haversine_fallback");
});


const REAL_FETCH = globalThis.fetch;
const KEYS = ["GOOGLE_MAPS_SERVER_API_KEY", "GOOGLE_PLACES_API_KEY"] as const;

async function withKeys(maps: string | undefined, run: () => Promise<void>) {
  const saved = KEYS.map((k) => process.env[k]);
  delete process.env.GOOGLE_PLACES_API_KEY;
  if (maps === undefined) delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
  else process.env.GOOGLE_MAPS_SERVER_API_KEY = maps;
  try {
    await run();
  } finally {
    globalThis.fetch = REAL_FETCH;
    KEYS.forEach((k, i) => {
      if (saved[i] === undefined) delete process.env[k];
      else process.env[k] = saved[i];
    });
  }
}

test("legs fall back to straight line x1.3 without a key, with no fetch", async () => {
  await withKeys(undefined, async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error("no"); }) as typeof fetch;
    const pts = [{ lat: 18, lon: 121 }, { lat: 18.01, lon: 121 }, { lat: 18, lon: 121 }];
    const r = await computeDrivingLegs(pts);
    assert.equal(calls, 0);
    assert.equal(r.source, "haversine_fallback");
    assert.equal(r.encodedPolyline, null);
    assert.deepEqual(r.legs, [{ meters: 1446, seconds: 260 }, { meters: 1446, seconds: 260 }]);
  });
});

function chunkEcho(bodies: any[], legCount?: (n: number) => number): typeof fetch {
  return (async (_u: unknown, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    bodies.push(b);
    const n = b.intermediates.length + 1;
    const coords: [number, number][] = [b.origin, ...b.intermediates, b.destination]
      .map((w: any) => [w.location.latLng.latitude, w.location.latLng.longitude]);
    return new Response(JSON.stringify({ routes: [{ distanceMeters: n * 100, duration: `${n * 10}s`,
      polyline: { encodedPolyline: encodePolyline(coords, 5) },
      legs: Array.from({ length: legCount ? legCount(n) : n }, () => ({ distanceMeters: 100, duration: "10s" })) }] }));
  }) as typeof fetch;
}

test("30 points are sent as two chunks and stitched", async () => {
  await withKeys("test", async () => {
    const bodies: any[] = [];
    globalThis.fetch = chunkEcho(bodies);
    const pts = Array.from({ length: 30 }, (_, i) => ({ lat: 18 + i * 0.001, lon: 121 }));
    const r = await computeDrivingLegs(pts);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].intermediates.length, 25);
    assert.equal(r.legs.length, 29);
    assert.equal(r.durationSeconds, 290);
    assert.equal(r.distanceKm, 2.9);
    assert.equal(decodePolyline(r.encodedPolyline!, 5).length, 30);
    assert.equal(r.source, "google_routes");
  });
});

test("two chunks share one time limit: an admin waits for the answer", async () => {
  await withKeys("test", async () => {
    const limits: unknown[] = [];
    const answer = chunkEcho([]);
    globalThis.fetch = (async (u: unknown, init: RequestInit) => {
      limits.push(init.signal);
      return answer(u as string, init);
    }) as typeof fetch;
    await computeDrivingLegs(Array.from({ length: 30 }, (_, i) => ({ lat: 18 + i * 0.001, lon: 121 })));
    assert.equal(limits.length, 2);
    assert.ok(limits[0] instanceof AbortSignal);
    assert.equal(limits[1], limits[0]);
  });
});

test("a leg count mismatch in any chunk makes the whole result the fallback", async () => {
  await withKeys("test", async () => {
    const bodies: any[] = [];
    let call = 0;
    const good = chunkEcho(bodies);
    const bad = chunkEcho(bodies, (n) => n - 1);
    globalThis.fetch = (async (u: unknown, init: RequestInit) =>
      (++call === 1 ? good : bad)(u as string, init)) as typeof fetch;
    const pts = Array.from({ length: 30 }, (_, i) => ({ lat: 18 + i * 0.001, lon: 121 }));
    const r = await computeDrivingLegs(pts);
    assert.equal(r.source, "haversine_fallback");
    assert.equal(r.encodedPolyline, null);
    assert.equal(r.legs.length, 29);
  });
});

test("a non-OK response and a thrown fetch both fall back", async () => {
  await withKeys("test", async () => {
    const pts = [{ lat: 18, lon: 121 }, { lat: 18.01, lon: 121 }];
    globalThis.fetch = (async () => new Response("nope", { status: 500 })) as typeof fetch;
    assert.equal((await computeDrivingLegs(pts)).source, "haversine_fallback");
    globalThis.fetch = (async () => { throw new Error("down"); }) as typeof fetch;
    assert.equal((await computeDrivingLegs(pts)).source, "haversine_fallback");
  });
});
