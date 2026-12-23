import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as m from "./etrike-route-map";
import { regionFor } from "./map-region";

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

test("etrikeMapMarkers: one per stop in sequence order, numbered, with waiting counts", () => {
  const markers = m.etrikeMapMarkers(SHUFFLED, null);
  assert.deepEqual(markers.map((k) => [k.id, k.ordinal, k.waitingCount, k.title, k.description]), [
    [1, 1, 0, "Stop 1", "towards Stop 3 · 0 waiting"],
    [2, 2, 0, "Stop 2", "towards Stop 3 · 0 waiting"],
    [3, 3, 2, "Stop 3", "towards Stop 3 · 2 waiting"],
    [4, 4, 0, "Stop 4", "towards Stop 3 · 0 waiting"],
  ]);
  assert.deepEqual(markers[0].coordinate, { latitude: 18.30, longitude: 121.30 });
  assert.ok(markers.every((k) => !k.isNext && !k.isLast)); // before the first stop is reached
});

test("etrikeMapMarkers: last-reached and next stops marked as in the list", () => {
  const markers = m.etrikeMapMarkers(SHUFFLED, 3);
  assert.deepEqual(markers.map((k) => [k.id, k.isLast, k.isNext]), [
    [1, false, true],
    [2, false, false],
    [3, true, false],
    [4, false, true],
  ]);
  // A retired last stop highlights nothing.
  assert.ok(m.etrikeMapMarkers(LOOP, 99).every((k) => !k.isNext && !k.isLast));
});

test("etrikeMapMarkers: spoken label is name, direction, waiting, then next/last", () => {
  const markers = m.etrikeMapMarkers(LOOP, 1);
  assert.equal(markers[0].accessibilityLabel, "Stop 1, towards Stop 3, 0 waiting, Last stop");
  assert.equal(markers[1].accessibilityLabel, "Stop 2, towards Stop 3, 0 waiting, Next stop");
  assert.equal(markers[3].accessibilityLabel, "Stop 4, towards Stop 3, 0 waiting");
  // Negative or fractional counts from a bad payload never show as such.
  const odd = m.etrikeMapMarkers([stop(9, 1, 18.3, 121.3, -2), stop(8, 2, 18.31, 121.3, 2.7)], null);
  assert.deepEqual(odd.map((k) => k.waitingCount), [0, 2]);
});

test("etrikeMapMarkers / etrikeRouteLine: stops without a usable position are left off the map", () => {
  const bad = [stop(1, 1, 18.3, 121.3), stop(2, 2, Number.NaN, 121.3), stop(3, 3, 18.32, 121.31), stop(4, 4, 95, 121.3)];
  assert.deepEqual(m.etrikeMapMarkers(bad, null).map((k) => k.id), [1, 3]);
  assert.deepEqual(m.etrikeRouteLine(bad), [
    { latitude: 18.3, longitude: 121.3 },
    { latitude: 18.32, longitude: 121.31 },
  ]);
});

test("etrikeRouteLine: straight segments joining the stops in sequence, closing the loop", () => {
  assert.deepEqual(m.etrikeRouteLine(SHUFFLED), [
    { latitude: 18.30, longitude: 121.30 },
    { latitude: 18.31, longitude: 121.31 },
    { latitude: 18.32, longitude: 121.30 },
    { latitude: 18.31, longitude: 121.29 },
    { latitude: 18.30, longitude: 121.30 }, // back to stop 1: e-trike routes are loops
  ]);
  // Two stops: one segment, not drawn twice. One or none: no line.
  assert.equal(m.etrikeRouteLine([LOOP[0], LOOP[1]]).length, 2);
  assert.deepEqual(m.etrikeRouteLine([LOOP[0]]), []);
  assert.deepEqual(m.etrikeRouteLine([]), []);
});

test("etrikeMapRegion: fits every stop, plus the driver when known", () => {
  const stopsOnly = m.etrikeMapRegion(LOOP, null);
  assert.deepEqual(
    stopsOnly,
    regionFor(LOOP.map((s) => ({ latitude: s.lat, longitude: s.lon }))),
  );
  const far = { latitude: 18.40, longitude: 121.30 };
  const withDriver = m.etrikeMapRegion(LOOP, far);
  assert.ok(withDriver.latitude - withDriver.latitudeDelta / 2 <= 18.30);
  assert.ok(withDriver.latitude + withDriver.latitudeDelta / 2 >= 18.40);
  // No usable stop: centre on the driver, else the default.
  assert.deepEqual(m.etrikeMapRegion([], far), regionFor([far]));
  assert.deepEqual(m.etrikeMapRegion([], null), regionFor([]));
});

test("etrikeMapLabel and the e-trike vehicle icon", () => {
  assert.equal(m.etrikeMapLabel(4), "Route map: 4 stops");
  assert.equal(m.etrikeMapLabel(1), "Route map: 1 stop");
  assert.equal(m.ETRIKE_MAP_VEHICLE_ICON, "rickshaw-electric");
});

test("etrikeMapHeight: about 37% of the window, kept between 220 and 420", () => {
  // 1080x2340 at 420 dpi is about 891 dp tall.
  assert.equal(m.etrikeMapHeight(891), 330);
  assert.equal(m.etrikeMapHeight(500), 220);
  assert.equal(m.etrikeMapHeight(2000), 420);
  assert.equal(m.etrikeMapHeight(Number.NaN), 220);
});

test("showEtrikeMap: only with an assignment (not loading, errored or unassigned)", () => {
  assert.equal(m.showEtrikeMap("assigned"), true);
  for (const s of ["loading", "error", "unassigned"] as const) assert.equal(m.showEtrikeMap(s), false, s);
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("wiring: the Route panel shows the route map between the Full card and the stop list", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  assert.match(panel, /import \{ RouteMap \} from "@\/components\/RouteMap";/);
  // Hooks are never conditional (Plan C): the window size is read at the top.
  const hookAt = panel.indexOf("useWindowDimensions()");
  assert.ok(hookAt > 0 && hookAt < panel.indexOf("let body: React.ReactNode;"));
  const mapAt = panel.indexOf("<RouteMap");
  assert.ok(mapAt > panel.indexOf("ETRIKE_FULL_HINT}</Text>"), "map after the Full switch");
  assert.ok(mapAt < panel.indexOf("{rows.map((row, i) =>"), "map before the stop list");
  assert.ok(mapAt > panel.indexOf("} else {\n    const { route, stops, lastStopId } = assignment;"), "only in the assigned branch");
  assert.match(panel, /showEtrikeMap\(state\)/);
  assert.match(panel, /const mapMarkers = etrikeMapMarkers\(stops, lastStopId\);/);
  assert.match(panel, /stops=\{mapMarkers\}/);
  // Remounts (and refits) when the route, its stops or the driver position appear or change.
  assert.match(panel, /key=\{`\$\{route.id\}:/);
  assert.match(panel, /etrikeMapLabel\(mapMarkers.length\)/);
  assert.match(panel, /stopLine=\{etrikeRouteLine\(stops\)\}/);
  assert.match(panel, /fitRegion=\{etrikeMapRegion\(stops, myPosition\)\}/);
  assert.match(panel, /accessibilityLabel=\{etrikeMapLabel\(stops\.length\)\}/);
  assert.match(panel, /icon: ETRIKE_MAP_VEHICLE_ICON/);
  // The driver's own position comes from DriverStatusContext, as on the on-demand Home.
  assert.match(panel, /driver\.location/);
  assert.doesNotMatch(panel, /expo-location|requestForegroundPermissionsAsync/);
  assert.doesNotMatch(panel, /No map/);
});

test("wiring: RouteMap keeps its old region math and adds the stops mode", () => {
  const map = read("../components/RouteMap.tsx");
  assert.match(map, /import \{ regionFor \} from "@\/lib\/map-region";/);
  assert.doesNotMatch(map, /function regionFor\(/);
  assert.match(map, /stops\?: RouteMapStop\[\];/);
  assert.match(map, /stopLine\?: LatLng\[\];/);
  assert.match(map, /fitRegion\?: Region;/);
  assert.match(map, /accessibilityLabel=\{stop\.accessibilityLabel\}/);
});
