/**
 * Map look (release 2, D02): a normal light road map instead of the satellite
 * picture, a route line and pins that can be read on it in the sun.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import palette from "../constants/colors";
import { contrastRatio } from "./contrast";
import { LIGHT_MAP_STYLE, MAP_BASE_COLORS, lguRoute, lguStopPin, lguVehiclePin, mapStyle } from "./map-style";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const SCREENS = ["../components/RouteMap.tsx", "../app/trip/[id]/navigate.tsx"];

test("contrastRatio: the WCAG ends, either way round", () => {
  assert.equal(Math.round(contrastRatio("#000000", "#ffffff")), 21);
  assert.equal(contrastRatio("#A6F04D", "#A6F04D"), 1);
  assert.equal(contrastRatio("#123456", "#abcdef"), contrastRatio("#abcdef", "#123456"));
  assert.throws(() => contrastRatio("red", "#fff"));
});

test("vehicle pin: a dark icon on lime, with a dark edge that shows on the light map", () => {
  assert.equal(mapStyle.vehiclePin.background, palette.dark.accent);
  assert.ok(contrastRatio(mapStyle.vehiclePin.icon, mapStyle.vehiclePin.background) >= 4.5);
  for (const base of Object.values(MAP_BASE_COLORS)) {
    assert.ok(contrastRatio(mapStyle.vehiclePin.edge, base) >= 3, base);
  }
});

test("route line: 6 px bright on a 10 px dark edge; the edge shows on every ground colour", () => {
  assert.equal(mapStyle.route.color, palette.dark.mapRoute);
  assert.equal(mapStyle.route.width, 6);
  assert.equal(mapStyle.route.edgeColor, "#14532D");
  assert.equal(mapStyle.route.edgeWidth, 10);
  assert.ok(contrastRatio(mapStyle.route.color, mapStyle.route.edgeColor) >= 3);
  for (const base of Object.values(MAP_BASE_COLORS)) {
    assert.ok(contrastRatio(mapStyle.route.edgeColor, base) >= 3, base);
  }
});

test("straight line: dotted, and dark enough to see", () => {
  // react-native-maps draws dots only for a round cap (MapPolyline.java).
  assert.equal(mapStyle.straightLine.lineCap, "round");
  assert.equal(mapStyle.straightLine.dashPattern.length, 2);
  for (const base of Object.values(MAP_BASE_COLORS)) {
    assert.ok(contrastRatio(mapStyle.straightLine.color, base) >= 3, base);
  }
});

test("pickup and drop-off pins: different colours, readable icons", () => {
  assert.equal(mapStyle.dropoffPin.background, palette.dark.destructive);
  assert.notEqual(mapStyle.pickupPin.background, mapStyle.dropoffPin.background);
  // Icons are graphics: 3:1.
  assert.ok(contrastRatio(mapStyle.pickupPin.icon, mapStyle.pickupPin.background) >= 3);
  assert.ok(contrastRatio(mapStyle.dropoffPin.icon, mapStyle.dropoffPin.background) >= 3);
});

test("LGU road line: 6 px in the vehicle's colour on a 9 px dark edge; joins are thin dashes", () => {
  assert.deepEqual([lguRoute.ejeep, lguRoute.etrike, lguRoute.edgeColor], ["#F2A531", "#A6F04D", "#0A1723"]);
  assert.deepEqual([lguRoute.width, lguRoute.edgeWidth, lguRoute.joined.width], [6, 9, 3]);
  assert.equal(lguRoute.joined.dashPattern.length, 2);
  for (const line of [lguRoute.ejeep, lguRoute.etrike]) assert.ok(contrastRatio(line, lguRoute.edgeColor) >= 3);
  for (const base of Object.values(MAP_BASE_COLORS)) {
    assert.ok(contrastRatio(lguRoute.edgeColor, base) >= 3, base);
    assert.ok(contrastRatio(lguRoute.joined.color, base) >= 3, base);
  }
});

test("LGU stop pins: the number reads in every state, and the pin shows on the light map", () => {
  const { badge, ...states } = lguStopPin;
  assert.deepEqual(Object.keys(states).sort(), ["lastReached", "later", "next", "passed"]);
  for (const [state, pin] of [...Object.entries(states), ["badge", badge] as const]) {
    assert.ok(contrastRatio(pin.text, pin.background) >= 4.5, state);
    // The fill or its edge: one of them stands out from every ground colour.
    for (const base of Object.values(MAP_BASE_COLORS)) {
      const best = Math.max(contrastRatio(pin.background, base), contrastRatio(pin.edge, base));
      assert.ok(best >= 3, `${state} on ${base}`);
    }
  }
  assert.equal(badge.background, "#F2A531");
});

test("LGU vehicle pins: a dark icon that reads on amber and on blue, inside a white edge", () => {
  assert.notEqual(lguVehiclePin.ejeep, lguVehiclePin.etrike);
  for (const fill of [lguVehiclePin.ejeep, lguVehiclePin.etrike]) {
    assert.ok(contrastRatio(lguVehiclePin.icon, fill) >= 4.5, fill);
  }
  assert.equal(lguVehiclePin.edge, "#FFFFFF");
});

test("light style: every ground, road, water and text colour is set, so nothing stays dark", () => {
  // Android ignores `userInterfaceStyle`; what the style leaves out keeps the
  // phone's own (maybe dark) colour.
  const has = (feature: string | undefined, element: string) =>
    LIGHT_MAP_STYLE.some(
      (r) => r.featureType === feature && r.elementType === element && r.stylers.some((s) => "color" in s),
    );
  assert.ok(has(undefined, "geometry"));
  assert.ok(has(undefined, "labels.text.fill"));
  assert.ok(has(undefined, "labels.text.stroke"));
  for (const f of ["landscape", "landscape.natural.terrain", "landscape.man_made", "poi.park", "water"]) {
    assert.ok(has(f, "geometry"), f);
  }
  for (const f of ["road", "road.arterial", "road.highway"]) {
    assert.ok(has(f, "geometry.fill"), f);
    assert.ok(has(f, "geometry.stroke"), f);
  }
});

test("wiring: no satellite picture; both maps use the light style and the shared colours", () => {
  for (const p of SCREENS) {
    const src = read(p);
    assert.doesNotMatch(src, /hybrid|satellite/, p);
    assert.match(src, /mapType="standard"/, p);
    assert.match(src, /userInterfaceStyle="light"/, p);
    assert.match(src, /customMapStyle=\{LIGHT_MAP_STYLE\}/, p);
    assert.match(src, /mapStyle\.vehiclePin\.icon/, p);
    assert.match(src, /mapStyle\.vehiclePin\.edge/, p);
    assert.match(src, /mapStyle\.dropoffPin/, p);
    assert.match(src, /<MapRoadLine/, p);
    assert.doesNotMatch(src, /strokeColor=\{colors\./, p);
  }
});

test("wiring: RouteMap offers a dotted line, padding for overlays, and full-screen", () => {
  const map = read("../components/RouteMap.tsx");
  assert.match(map, /straightLine\?: \[LatLng, LatLng\];/);
  assert.match(map, /mapPadding\?: EdgePadding;/);
  assert.match(map, /fill\?: boolean;/);
  assert.match(map, /mapPadding=\{mapPadding\}/);
  // New padding frames the map again: the route must fit in the visible part.
  assert.match(map, /frameKey = frame \? `\$\{regionKey\(frame\)\}\|\$\{paddingKey\}`/);
});

test("wiring: RouteMap draws no fake road, and a following map moves when its padding changes", () => {
  const map = read("../components/RouteMap.tsx");
  assert.match(map, /tripLine\(pickup, dropoff, /);
  assert.doesNotMatch(map, /\? \[pickup, dropoff\]/);
  assert.match(map, /mapFramePoints\(\{/);
  assert.match(map, /\[driver\?\.latitude, driver\?\.longitude, followDriver, following, mapReady, paddingKey\]/);
  // Every vehicle on the map has the readable pin, the e-trike route map's too.
  assert.equal(map.match(/mapStyle\.vehiclePin\.icon/g)?.length, 2);
});

test("wiring: dark status bar icons while a light map is behind them, only on the screen in front", () => {
  for (const p of ["../app/trip/[id].tsx", "../app/trip/[id]/navigate.tsx"]) {
    assert.match(read(p), /<MapStatusBar \/>/, p);
  }
  const bar = read("../components/MapStatusBar.tsx");
  assert.match(bar, /useFocusEffect/);
  assert.match(bar, /<StatusBar style="dark" \/>/);
});

test("wiring: every other page, the gates and the loading page have a status bar too", () => {
  const layout = read("../app/_layout.tsx");
  // Once, before the pages: the dark one of a map page comes later and wins.
  assert.match(layout, /<SafeAreaProvider>\s*<StatusBar style="light" \/>\s*<ErrorBoundary>/);
  assert.match(layout, /import \{ StatusBar \} from "expo-status-bar";/);
  assert.equal(layout.match(/<StatusBar\b/g)?.length, 1);
});
