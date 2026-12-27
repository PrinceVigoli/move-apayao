import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { decodePolyline, encodePolyline } from "./road-match";
import { findRoadRoute } from "./road-route";

const REAL_FETCH = globalThis.fetch;
const KEYS = ["GOOGLE_MAPS_SERVER_API_KEY", "GOOGLE_PLACES_API_KEY"] as const;
let saved: (string | undefined)[] = [];
/** A road is kept for ten minutes, so every test asks for another pair of places. */
let next = 0;
const places = () => {
  const lat = 18.2 + ++next / 100;
  return { from: { lat, lon: 121.37 }, to: { lat, lon: 121.39 } };
};

beforeEach(() => {
  saved = KEYS.map((name) => process.env[name]);
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "test";
  delete process.env.GOOGLE_PLACES_API_KEY;
});
afterEach(() => {
  globalThis.fetch = REAL_FETCH;
  KEYS.forEach((name, i) => {
    if (saved[i] === undefined) delete process.env[name];
    else process.env[name] = saved[i];
  });
});

/** Google gives this answer, or throws it. The list has one entry for each time it is asked. */
const google = (status: number, body: unknown) => {
  const asked: number[] = [];
  globalThis.fetch = (async () => {
    asked.push(status);
    if (body instanceof Error) throw body;
    return Response.json(body, { status });
  }) as typeof fetch;
  return asked;
};
const ROAD = { routes: [{ distanceMeters: 2600, duration: "372s", polyline: { encodedPolyline: "abc" } }] };
const LINE: [number, number][] = [[18.21, 121.37], [18.2123456, 121.38], [18.21, 121.39]];
/** Our own road service with one road of `meters`; null = it gives an error. */
const own = (meters: number | null, seconds = 420.4) => {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    return meters === null
      ? Response.json({ code: "NoRoute" }, { status: 400 })
      : Response.json({ code: "Ok", routes: [{ geometry: encodePolyline(LINE), legs: [{ distance: meters, duration: seconds }] }] });
  }) as unknown as typeof fetch;
  return { urls, options: { osrmUrl: "http://osrm.test:5000", fetchImpl } };
};
const LIMIT = { error: { code: 429, message: "Quota exceeded", status: "RESOURCE_EXHAUSTED" } };

test("Google knows the road: our own road service is not asked", async () => {
  google(200, ROAD);
  const { from, to } = places();
  const { urls, options } = own(2500);
  assert.deepEqual(await findRoadRoute(from, to, options), {
    distanceKm: 2.6, durationSeconds: 372, encodedPolyline: "abc", source: "google_routes",
  });
  assert.deepEqual(urls, []);
});

test("Google's daily limit is reached: the fare is made from our own road", async () => {
  google(429, LIMIT);
  const { from, to } = places();
  const { urls, options } = own(2514.6);
  const road = await findRoadRoute(from, to, options);
  assert.equal(road?.source, "osrm");
  assert.equal(road?.distanceKm, 2.515);
  assert.equal(road?.durationSeconds, 420);
  assert.match(urls[0]!, new RegExp(`/route/v1/driving/121\\.370000,${from.lat.toFixed(6)};121\\.390000,${to.lat.toFixed(6)}\\?`));
  // The apps read a trip's line with precision 5, as Google's.
  const drawn = decodePolyline(road!.encodedPolyline!, 5);
  assert.equal(drawn.length, LINE.length);
  drawn.forEach(([lat, lon], i) => {
    assert.ok(Math.abs(lat - LINE[i]![0]) < 1e-5 && Math.abs(lon - LINE[i]![1]) < 1e-5);
  });
});

test("no billing, no road or no answer from Google: also our own road", async () => {
  for (const [status, body] of [
    [403, { error: { status: "PERMISSION_DENIED" } }],
    [200, {}],
    [0, new TypeError("fetch failed")],
  ] as const) {
    const asked = google(status, body);
    const { from, to } = places();
    assert.equal((await findRoadRoute(from, to, own(2500).options))?.source, "osrm", String(status));
    assert.equal(asked.length, 1, String(status));
  }
});

test("no Google key: our own road, without asking Google", async () => {
  delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
  const asked = google(200, ROAD);
  const { from, to } = places();
  assert.equal((await findRoadRoute(from, to, own(2500).options))?.source, "osrm");
  assert.deepEqual(asked, []);
});

test("the fare on the button and the booking use the same road, whoever answers next", async () => {
  google(429, LIMIT);
  const first = places();
  const shown = await findRoadRoute(first.from, first.to, own(2000).options);
  const asked = google(200, ROAD);
  assert.deepEqual(await findRoadRoute(first.from, first.to, own(9000).options), shown);
  assert.deepEqual(asked, []);

  const second = places();
  assert.equal((await findRoadRoute(second.from, second.to, own(2000).options))?.distanceKm, 2.6);
  google(429, LIMIT);
  assert.equal((await findRoadRoute(second.from, second.to, own(2000).options))?.distanceKm, 2.6);
  assert.equal((await findRoadRoute(second.to, second.from, own(2000).options))?.distanceKm, 2, "the way back is another road");
});

test("asked twice at the same moment: the first answer counts for both", async () => {
  const { from, to } = places();
  let giveUp!: (err: Error) => void;
  const asked = new Promise<void>((resolve) => {
    globalThis.fetch = (() => {
      resolve();
      return new Promise<Response>((_, reject) => { giveUp = reject; });
    }) as typeof fetch;
  });
  const slow = findRoadRoute(from, to, own(9000).options);
  await asked;
  google(200, ROAD);
  assert.equal((await findRoadRoute(from, to, own(9000).options))?.distanceKm, 2.6);
  giveUp(new TypeError("timeout"));
  assert.equal((await slow)?.distanceKm, 2.6, "already on somebody's button");
  assert.equal((await findRoadRoute(from, to, own(9000).options))?.distanceKm, 2.6);
});

test("a road is kept for ten minutes after its last use", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  google(429, LIMIT);
  const { from, to } = places();
  const km = async (meters: number) => (await findRoadRoute(from, to, own(meters).options))?.distanceKm;
  assert.equal(await km(2000), 2);
  t.mock.timers.tick(9 * 60_000);
  assert.equal(await km(3000), 2);
  t.mock.timers.tick(9 * 60_000);
  assert.equal(await km(3000), 2);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(await km(3000), 3);
});

test("neither knows the road: null, never a straight line, and asked again next time", async () => {
  google(429, LIMIT);
  const { from, to } = places();
  assert.equal(await findRoadRoute(from, to, { osrmUrl: "" }), null, "no road service of our own");
  assert.equal(await findRoadRoute(from, to, own(null).options), null);
  assert.equal((await findRoadRoute(from, to, own(2500).options))?.distanceKm, 2.5);
});

test("a place more than 500 m from any road we know has no fare: the missing part would not be paid", async () => {
  google(429, LIMIT);
  const { from, to } = places();
  const { urls, options } = own(2500);
  await findRoadRoute(from, to, options);
  // OSRM itself then answers NoSegment.
  assert.equal(new URL(urls[0]!).searchParams.get("radiuses"), "500;500");
});
