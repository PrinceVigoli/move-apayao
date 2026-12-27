import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { decodePolyline, encodePolyline } from "./road-match";
import { findRoadRoute } from "./road-route";

const REAL_FETCH = globalThis.fetch;
const KEYS = ["GOOGLE_MAPS_SERVER_API_KEY", "GOOGLE_PLACES_API_KEY"] as const;
let saved: (string | undefined)[] = [];
/** Google's roads are kept for ten minutes, so every test asks for another pair of places. */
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

const google = (status: number, body: unknown) => {
  globalThis.fetch = (async () => Response.json(body, { status })) as typeof fetch;
};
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
  google(200, { routes: [{ distanceMeters: 2600, duration: "372s", polyline: { encodedPolyline: "abc" } }] });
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

test("no key, no billing or no answer from Google: also our own road", async () => {
  for (const stop of [
    () => { delete process.env.GOOGLE_MAPS_SERVER_API_KEY; },
    () => google(403, { error: { status: "PERMISSION_DENIED" } }),
    () => google(200, {}),
    () => { globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch; },
  ]) {
    stop();
    const { from, to } = places();
    assert.equal((await findRoadRoute(from, to, own(2500).options))?.source, "osrm");
  }
});

test("neither knows the road: null, never a straight line", async () => {
  google(429, LIMIT);
  const { from, to } = places();
  assert.equal(await findRoadRoute(from, to, own(null).options), null);
  assert.equal(await findRoadRoute(from, to, { osrmUrl: "" }), null, "no road service of our own");
});

test("our own road is far shorter than the straight line: a road is missing on the map, so no fare", async () => {
  google(429, LIMIT);
  const { from, to } = places();
  // The places are 2.1 km apart.
  assert.equal(await findRoadRoute(from, to, own(1800).options), null);
  assert.equal((await findRoadRoute(from, to, own(2000).options))?.distanceKm, 2, "a little shorter is normal");
});
