import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { placesFrom } from "./fixtures/saved-loop";
import { buildLineUrl, fetchOsrmLine } from "./osrm-line";
import { builtLine, roadPath } from "./road-line";
import { encodePolyline } from "./road-match";

const at = placesFrom({ lat: 18.25, lon: 121.36 });
const STOPS = [at(0, 0), at(3000, 0), at(3000, 2000)];
const ROAD = [at(0, 5), at(1500, 200), at(3000, 5), at(3000, 1995)];
const osrmUrl = "http://osrm.test:5000/";

const answer = (over: Record<string, unknown> = {}, route: Record<string, unknown> = {}) => ({
  code: "Ok",
  routes: [{
    geometry: encodePolyline(ROAD.map((p) => [p.lat, p.lon])),
    legs: [{ distance: 3040.4, duration: 200.6 }, { distance: 1990, duration: 130 }],
    ...route,
  }],
  ...over,
});
const replying = (body: unknown, status = 200) => {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    return typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status });
  }) as unknown as typeof fetch;
  return { urls, fetchImpl };
};

test("one request with every stop in travel order, lon before lat", async () => {
  const { urls, fetchImpl } = replying(answer());
  const line = await fetchOsrmLine(STOPS, { osrmUrl, fetchImpl });
  assert.deepEqual(urls, [buildLineUrl("http://osrm.test:5000", STOPS)]);
  const url = new URL(urls[0]!);
  assert.equal(url.pathname, `/route/v1/driving/${STOPS.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(";")}`);
  assert.deepEqual(Object.fromEntries(url.searchParams), { overview: "full", geometries: "polyline6", steps: "false", continue_straight: "default" });
  assert.equal(line!.points.length, ROAD.length);
  line!.points.forEach((p, i) => {
    assert.ok(Math.abs(p.lat - ROAD[i]!.lat) < 1e-6 && Math.abs(p.lon - ROAD[i]!.lon) < 1e-6, "read as polyline6");
  });
  assert.deepEqual(line!.legs, [{ seconds: 201, meters: 3040 }, { seconds: 130, meters: 1990 }]);
});

test("the navigation tests' OSRM answer is read too, and keeps its length when stored as precision 5", async () => {
  const answered = JSON.parse(readFileSync(new URL("./fixtures/osrm/route-ok.json", import.meta.url), "utf8"));
  const line = await fetchOsrmLine([{ lat: 18.283, lon: 121.372 }, { lat: 18.2902, lon: 121.3771 }], { osrmUrl, fetchImpl: replying(answered).fetchImpl });
  assert.deepEqual(line!.legs, [{ seconds: 141, meters: 1013 }]);
  assert.ok(Math.abs(builtLine(line!.points)!.lengthM - roadPath(line!.points)!.lengthM) < 1);
});

test("null, never a throw, for anything that is not the whole road", async () => {
  const bad: [string, unknown, number?][] = [
    ["no road", { code: "NoRoute", message: "Impossible route" }, 400],
    ["a server error", { code: "Ok" }, 500],
    ["not JSON", "<html>", 502],
    ["no routes", answer({ routes: [] })],
    ["a leg missing", answer({}, { legs: [{ distance: 1, duration: 1 }] })],
    ["a leg without a distance", answer({}, { legs: [{ duration: 1 }, { distance: 1, duration: 1 }] })],
    ["no geometry", answer({}, { geometry: null })],
    ["a cut-off geometry", answer({}, { geometry: "_p~iF~ps|" })],
    ["nothing", null],
  ];
  for (const [what, body, status] of bad) {
    assert.equal(await fetchOsrmLine(STOPS, { osrmUrl, fetchImpl: replying(body, status).fetchImpl }), null, what);
  }
  const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
  assert.equal(await fetchOsrmLine(STOPS, { osrmUrl, fetchImpl: down }), null);
});

test("no road service configured: null without a call", async () => {
  const { urls, fetchImpl } = replying(answer());
  assert.equal(await fetchOsrmLine(STOPS, { osrmUrl: "", fetchImpl }), null);
  assert.deepEqual(urls, []);
});
