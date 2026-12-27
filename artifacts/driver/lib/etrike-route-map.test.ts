import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as m from "./etrike-route-map";
import { runLine, stopLabel } from "./lgu-map";

const stop = (id: number, sequence: number, lat: number, lon: number, waitingCount = 0) => ({
  id,
  name: `Stop ${id}`,
  sequence,
  lat,
  lon,
  isEnd: false,
  directionLabel: "towards Stop 3",
  waitingCount,
});
const LOOP = [
  stop(1, 1, 18.30, 121.30),
  stop(2, 2, 18.31, 121.31),
  stop(3, 3, 18.32, 121.30, 2),
  stop(4, 4, 18.31, 121.29),
];
// The server's order is not trusted (ruling C4).
const SHUFFLED = [LOOP[2], LOOP[0], LOOP[3], LOOP[1]];

test("etrikeLguStops: one pin per stop in sequence order, numbered, with the people at it", () => {
  const pins = m.etrikeLguStops(SHUFFLED, null);
  assert.deepEqual(pins.map((k) => [k.key, k.ordinal, k.title, k.badge, k.state]), [
    ["1", 1, "Stop 1", 0, "later"],
    ["2", 2, "Stop 2", 0, "later"],
    ["3", 3, "Stop 3", 2, "later"],
    ["4", 4, "Stop 4", 0, "later"],
  ]);
  assert.deepEqual(pins[0].coordinate, { latitude: 18.30, longitude: 121.30 });
});

test("etrikeLguStops: one next stop and the last one reached, as in the list", () => {
  assert.deepEqual(m.etrikeLguStops(SHUFFLED, 3).map((k) => k.state), ["later", "later", "lastReached", "next"]);
  assert.deepEqual(m.etrikeLguStops(SHUFFLED, 4).map((k) => k.state), ["next", "later", "later", "lastReached"]);
  // A retired last stop marks nothing.
  assert.ok(m.etrikeLguStops(LOOP, 99).every((k) => k.state === "later"));
  assert.equal(stopLabel(m.etrikeLguStops(LOOP, 2)[2], "etrike"), "Stop 3, Stop 3, next stop, 2 waiting");
});

test("a stop's badge is the people at the stop; those on the road before it have their own pins", () => {
  const stops = [stop(1, 1, 18.3, 121.3), { ...stop(2, 2, 18.31, 121.31, 3), spotWaitingCount: 1 }];
  assert.deepEqual(m.etrikeLguStops(stops, 1).map((k) => k.badge), [0, 2]);
  const people = m.etrikePeople([{ id: 9, lat: 18.305, lon: 121.305, nextStopId: 2 }]);
  assert.deepEqual(people, [
    { id: "spot-9", coordinate: { latitude: 18.305, longitude: 121.305 }, label: null, isLive: false },
  ]);
});

test("a wrong count or place from the server is never drawn", () => {
  const odd = m.etrikeLguStops([stop(9, 1, 18.3, 121.3, -2), stop(8, 2, 18.31, 121.3, 2.7)], null);
  assert.deepEqual(odd.map((k) => k.badge), [0, 2]);
  const bad = [stop(1, 1, 18.3, 121.3), stop(2, 2, Number.NaN, 121.3), stop(3, 3, 18.32, 121.31), stop(4, 4, 95, 121.3)];
  assert.deepEqual(m.etrikeLguStops(bad, null).map((k) => [k.key, k.ordinal]), [["1", 1], ["3", 3]]);
  assert.deepEqual(m.etrikePeople([{ id: 1, lat: Number.NaN, lon: 121.3, nextStopId: 2 }]), []);
});

test("without a road the stops are joined with dashes only, never a solid line", () => {
  const lines = runLine({ polyline: null, stops: LOOP, loop: true });
  assert.deepEqual(lines.map((l) => l.style), ["joined"]);
  assert.deepEqual(lines[0].points.at(-1), lines[0].points[0], "back to stop 1: e-trike routes are loops");
});

test("etrikeMapLabel", () => {
  assert.equal(m.etrikeMapLabel(4), "Route map: 4 stops");
  assert.equal(m.etrikeMapLabel(1), "Route map: 1 stop");
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("wiring: the e-trike map draws the route's own road, the people, and the driver", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  assert.match(panel, /stops=\{etrikeLguStops\(stops, lastStopId\)\}/);
  assert.match(panel, /runLine\(\{ polyline: [\w?.]+, stops: sortStops\(stops\), loop: true \}\)/);
  assert.match(panel, /metersAhead\([\s\S]{0,120}\{ loop: true \}\)/);
  assert.match(panel, /people=\{etrikePeople\(shown\.spots\)\}/);
  assert.match(panel, /me=\{position\.point\}/);
  assert.match(panel, /etrikeMapLabel\(stops\.length\)/);
  // The driver's own position comes from the same place as the C-trike Home.
  assert.match(panel, /useHomePosition\(\)/);
  assert.doesNotMatch(panel, /expo-location|requestForegroundPermissionsAsync/);
  // The old small map joined the stops with a solid line.
  assert.doesNotMatch(panel, /components\/RouteMap"/);
});

test("wiring: metres are from the position of now, on the part of the loop between the last stop and the next", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  // The last known place stays on the map, but the e-trike may have driven on since.
  assert.match(panel, /const me = livePoint\(position, gate\.locationOff\);/);
  assert.match(panel, /const cameFrom = useCameFrom\(me\);/);
  assert.match(panel, /loopLeg\(roadPoints, inOrder, inOrder\.findIndex\(\(s\) => s\.id === nextId\)\)/);
  assert.match(panel, /placeOnLeg\(leg, me, cameFrom\)/);
  // A rough distance is never shown as the way to the next stop.
  assert.match(panel, /metersAhead\(roadPoints, me, target, \{ loop: true \}\), byRoad: false \}/);
});

test("wiring: the e-trike map opens with the whole loop, and duty does not change what the driver chose", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  // Always the same word: the map sets its view again only when `fit` changes.
  assert.match(panel, /\bfit="route"/);
  assert.doesNotMatch(panel, /\bfit=\{/);
  const map = read("../components/LguRouteMap.tsx");
  assert.match(map, /useState<LguMapView>\(fit\);\s*useEffect\(\(\) => setView\(fit\), \[fit\]\);/);
  // The driver's own vehicle is in it.
  assert.match(map, /const wholeRoute = regionFor\(me \? \[\.\.\.route, me\] : route, start\);/);
  // The e-jeep's map follows on duty, as before.
  const ejeep = read("../components/FixedLoopOperatorPanel.tsx");
  assert.match(ejeep, /fit=\{driver\.isOnline \|\| active \? "follow" : "route"\}/);
});

test("wiring: the C-trike map has no stops of its own any more", () => {
  const map = read("../components/RouteMap.tsx");
  assert.match(map, /import \{ regionFor, regionKey \} from "@\/lib\/map-region";/);
  assert.doesNotMatch(map, /RouteMapStop|stopLine|fitRegion|Show the whole route/);
});
