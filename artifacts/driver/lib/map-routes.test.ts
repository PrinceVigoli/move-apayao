/** Road lines for the LGU map: the new address, or the old server's service map (release 2, D19). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { MapRoutesResponse, PublicServiceMap } from "@workspace/api-client-react";
import { ejeepLine, etrikeLine, etrikeRoad, mapRoads, roadsOutOfDate, roadsRefetchMs } from "./map-routes";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const stops = [
  { sequence: 1, lat: 18.1, lon: 121.1 },
  { sequence: 2, lat: 18.2, lon: 121.2 },
];
const line = { polyline: "abc", lengthM: 900, stopMeasuresM: [0, 450], stopPinned: [true, true] };
const routes = {
  version: "1",
  hopRadiusM: 60,
  attribution: "© OpenStreetMap contributors",
  ejeep: null,
  etrikeRoutes: [
    { id: 7, name: "Route 1", fare: 15, municipality: null, stopsVersion: 4, stops, line },
    { id: 8, name: "Route 2", fare: 15, municipality: null, stopsVersion: 1, stops, line: null },
  ],
} as unknown as MapRoutesResponse;
const serviceMap = {
  ejeep: null,
  etrikeRoutes: [
    { id: 7, name: "Route 1", polyline: "old", stops: stops.map((s, i) => ({ name: `S${i}`, lat: s.lat, lon: s.lon })) },
    { id: 8, name: "Route 2", polyline: null, stops: stops.map((s, i) => ({ name: `S${i}`, lat: s.lat, lon: s.lon })) },
  ],
} as unknown as PublicServiceMap;

test("a line is used only for the same route with the same stops", () => {
  const roads = mapRoads({ routes, missing: false });
  assert.deepEqual(etrikeRoad(roads, { id: 7, stopsVersion: 4, stops }), { polyline: "abc", line });
  assert.equal(etrikeRoad(roads, { id: 7, stopsVersion: 5, stops }), undefined, "the stops changed since");
  assert.equal(etrikeRoad(roads, { id: 9, stopsVersion: 1, stops }), undefined);
  assert.equal(etrikeRoad(roads, { id: 8, stopsVersion: 1, stops }), null, "the server knows no road");
  assert.equal(etrikeRoad(mapRoads({ missing: false }), { id: 7, stopsVersion: 4, stops }), undefined, "not loaded");
});

test("without a version the stops themselves are compared, in loop order", () => {
  const roads = mapRoads({ routes, missing: false });
  assert.deepEqual(etrikeRoad(roads, { id: 7, stops: [stops[1], stops[0]] })?.polyline, "abc");
  assert.equal(etrikeRoad(roads, { id: 7, stops: [stops[0], { ...stops[1], lat: 18.21 }] }), undefined);
  assert.equal(etrikeRoad(roads, { id: 7, stops: [stops[0]] }), undefined);
});

test("old server: no such address, so the lines come from its service map, without distances", () => {
  const roads = mapRoads({ missing: true, older: serviceMap });
  assert.deepEqual(etrikeRoad(roads, { id: 7, stops }), { polyline: "old", line: null });
  assert.equal(etrikeRoad(roads, { id: 8, stops }), null);
  // A start without signal on an old server: nothing says "missing" yet, but its map was saved.
  assert.equal(etrikeRoad(mapRoads({ missing: false, older: serviceMap }), { id: 7, stops })?.polyline, "old");
  // The new address wins as soon as it answers.
  assert.equal(etrikeRoad(mapRoads({ routes, missing: false, older: serviceMap }), { id: 7, stopsVersion: 4, stops })?.polyline, "abc");
});

test("the line on the map: loaded, else kept on the phone for the same stops, else dashes", () => {
  const loaded = mapRoads({ routes, missing: false });
  const nothing = mapRoads({ missing: false });
  const saved = { route: { id: 7 }, stops, polyline: "kept" };
  assert.equal(etrikeLine(loaded, { id: 7, stopsVersion: 4, stops }, saved), "abc");
  assert.equal(etrikeLine(nothing, { id: 7, stopsVersion: 4, stops }, saved), "kept", "a start without signal");
  assert.equal(etrikeLine(nothing, { id: 7, stops: [stops[1], stops[0]] }, saved), "kept", "whatever the order");
  // The server says there is no road: the kept one is not used any more.
  assert.equal(etrikeLine(loaded, { id: 8, stopsVersion: 1, stops }, { ...saved, route: { id: 8 } }), null);
  // Kept for other stops, or for another route.
  assert.equal(etrikeLine(nothing, { id: 7, stops: [stops[0]] }, saved), null);
  assert.equal(etrikeLine(nothing, { id: 9, stops }, saved), null);
  assert.equal(etrikeLine(nothing, { id: 7, stops }, null), null);
  assert.equal(etrikeLine(nothing, { id: 7, stops }, undefined), null);
});

test("ejeepLine: the road of the trip's own direction, else dashes", () => {
  const ejeep = {
    directions: [
      { direction: "to_asc", line: { polyline: "out" } },
      { direction: "to_pudtol", line: null },
    ],
  };
  const roads = mapRoads({ routes: { ...routes, ejeep } as unknown as typeof routes, missing: false });
  assert.equal(ejeepLine(roads, "to_asc"), "out");
  assert.equal(ejeepLine(roads, "to_pudtol"), null, "not the other direction's road");
  assert.equal(ejeepLine(mapRoads({ routes: { ...routes, ejeep: null }, missing: false }), "to_asc"), null);
  assert.equal(ejeepLine(mapRoads({ missing: true }), "to_asc"), null, "an old server");
});

test("changed stops ask for the lines again; lines not loaded yet do not", () => {
  const roads = mapRoads({ routes, missing: false });
  assert.equal(roadsOutOfDate(roads, { id: 7, stopsVersion: 5, stops }), true);
  assert.equal(roadsOutOfDate(roads, { id: 7, stopsVersion: 4, stops }), false);
  assert.equal(roadsOutOfDate(roads, { id: 8, stopsVersion: 1, stops }), false, "known to have no road");
  assert.equal(roadsOutOfDate(mapRoads({ missing: false }), { id: 7, stopsVersion: 4, stops }), false);
  assert.equal(roadsOutOfDate(roads, null), false);
});

test("asked again every 6 hours, but soon after a failure", () => {
  const sixHours = 6 * 60 * 60 * 1000;
  const httpError = (status: number) => Object.assign(new Error("x"), { status });
  assert.equal(roadsRefetchMs({ status: "success", error: null }), sixHours);
  assert.equal(roadsRefetchMs({ status: "pending", error: null }), sixHours);
  // Without this a failed start left the driver without the road for the whole shift.
  assert.equal(roadsRefetchMs({ status: "error", error: new TypeError("Network request failed") }), 60_000);
  assert.equal(roadsRefetchMs({ status: "error", error: httpError(503) }), 60_000);
  assert.equal(roadsRefetchMs({ status: "error", error: httpError(404) }), sixHours, "an old server has no such address");
});

test("wiring: at start, on signal back and every 6 hours; the service map only on an old server", () => {
  const hook = read("../hooks/useMapRoutes.ts");
  assert.match(hook, /staleTime: SIX_HOURS_MS/);
  assert.match(hook, /refetchInterval: \(query: \{ state: RoadsState \}\) => roadsRefetchMs\(query\.state\)/);
  assert.match(hook, /refetchOnMount: "always"/);
  assert.match(hook, /refetchOnReconnect: "always"/);
  assert.match(hook, /!isMissingEndpoint\(error\) && count < 3/);
  assert.match(hook, /enabled: missing/);
});
