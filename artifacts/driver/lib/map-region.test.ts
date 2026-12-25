import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_MAP_CENTER, panelOverMap, regionFor } from "./map-region";

// regionFor moved out of components/RouteMap.tsx unchanged; these pin its
// math so every existing RouteMap caller keeps the same initial region.

test("regionFor: no points centres on the fallback, else the Apayao default, at 0.05", () => {
  assert.deepEqual(regionFor([]), { ...DEFAULT_MAP_CENTER, latitudeDelta: 0.05, longitudeDelta: 0.05 });
  assert.deepEqual(DEFAULT_MAP_CENTER, { latitude: 18.3121, longitude: 121.3214 });
  assert.deepEqual(regionFor([], { latitude: 18.4, longitude: 121.2 }), {
    latitude: 18.4,
    longitude: 121.2,
    latitudeDelta: 0.05,
    longitudeDelta: 0.05,
  });
});

test("regionFor: centre of the box, 1.6 x its span, never under 0.01", () => {
  const r = regionFor([
    { latitude: 18.3, longitude: 121.3 },
    { latitude: 18.4, longitude: 121.5 },
  ]);
  assert.ok(Math.abs(r.latitude - 18.35) < 1e-9);
  assert.ok(Math.abs(r.longitude - 121.4) < 1e-9);
  assert.ok(Math.abs(r.latitudeDelta - 0.16) < 1e-9);
  assert.ok(Math.abs(r.longitudeDelta - 0.32) < 1e-9);
  const one = regionFor([{ latitude: 18.3, longitude: 121.3 }], { latitude: 0, longitude: 0 });
  assert.deepEqual(one, { latitude: 18.3, longitude: 121.3, latitudeDelta: 0.01, longitudeDelta: 0.01 });
});

test("panelOverMap: the part of the trip page's map that lies behind the panel", () => {
  // Page 800, map 52% = 416: a panel of 384 just touches the map.
  assert.equal(panelOverMap({ pageHeight: 800, panelHeight: 384 }), 0);
  assert.equal(panelOverMap({ pageHeight: 800, panelHeight: 300 }), 0);
  assert.equal(panelOverMap({ pageHeight: 800, panelHeight: 560 }), 176);
  // Not measured yet.
  assert.equal(panelOverMap({ pageHeight: 0, panelHeight: 560 }), 0);
});

test("wiring: the offer and the trip page frame the map above the panel", () => {
  const page = readFileSync(new URL("../app/trip/[id].tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const map = page.slice(page.indexOf("<RouteMap"), page.indexOf("/>", page.indexOf("<RouteMap")));
  assert.match(map, /mapPadding=\{\{/);
  assert.match(map, /bottom: panelOverMap\(\{ pageHeight, panelHeight \}\)/);
  assert.match(map, /top: insets\.top \+ TOP_CONTROLS/);
  // Both panels are measured: the offer's and the trip's.
  assert.equal(page.match(/<View\s+onLayout=\{\(e\) => setPanelHeight\(e\.nativeEvent\.layout\.height\)\}\s+style=\{\[styles\.sheet,/g)?.length, 2);
  assert.match(page, /map: \{ height: `\$\{TRIP_MAP_SHARE \* 100\}%`/);
});
