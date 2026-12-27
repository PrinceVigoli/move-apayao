import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homeMapPadding } from "./home-layout";
import {
  DEFAULT_MAP_CENTER,
  TRIP_MAP_SHARE,
  panelOverMap,
  regionFor,
  tripPanelHeight,
  tripPanelLimit,
} from "./map-region";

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

// The owner's phone: 891 dp high; at text size 1.1 the foot is 129 with the phone's own bar.
// The Back and SOS buttons end 64 dp below the phone's bar at the top.
const phone = { pageHeight: 891, top: 32 + 64, footHeight: 129 };

test("tripPanelHeight: half of the page, with the passenger, the no-show and a bit of the next card in sight", () => {
  // At the pickup the no-show ends at 270 and the places at 432.
  assert.equal(tripPanelHeight({ ...phone, passengerEnd: 270, placesEnd: 432 }), 446);
  assert.ok(446 - 1 - 129 >= 270 + 14 + 20);
  // A name on two lines and "You're about 230 m from the pickup": as much higher as they need.
  assert.equal(tripPanelHeight({ ...phone, passengerEnd: 320, placesEnd: 482 }), 320 + 34 + 129);
  // 360 x 640.
  assert.equal(tripPanelHeight({ pageHeight: 640, top: 88, footHeight: 129, passengerEnd: 259, placesEnd: 421 }), 422);
  // Large text: 70 % at the most, the rest scrolls.
  assert.equal(tripPanelHeight({ pageHeight: 640, top: 88, footHeight: 177, passengerEnd: 739, placesEnd: 980 }), 448);
});

test("no panel covers the Back and SOS buttons, also when both bars move them down", () => {
  assert.equal(tripPanelLimit({ pageHeight: 891, top: 96 }), 624, "70 %");
  assert.equal(tripPanelLimit({ pageHeight: 0, top: 96 }), "70%", "until it is measured");
  // "No signal" and "Location is off" with large text: 205 dp on a phone 640 dp high.
  const top = 24 + 205 + 64;
  const limit = tripPanelLimit({ pageHeight: 640, top }) as number;
  assert.ok(640 - limit >= top);
  assert.equal(tripPanelHeight({ pageHeight: 640, top, footHeight: 177, passengerEnd: 739, placesEnd: 980 }), limit);
  // The map keeps a free part between them and the panel, for the pins.
  const map = 640 * TRIP_MAP_SHARE;
  const bottom = panelOverMap({ pageHeight: 640, panelHeight: limit });
  const padding = homeMapPadding({ pageHeight: map, top, bottom });
  assert.ok(map - padding.top - padding.bottom >= 120);
});

test("tripPanelHeight: the panel never ends just between two cards, which looks like the end", () => {
  // On the way the places end at 299: a bit of the tiles under them is in sight.
  assert.equal(tripPanelHeight({ ...phone, passengerEnd: 135, placesEnd: 299 }), 299 + 34 + 129);
  // Two long addresses: the edge goes through their card.
  assert.equal(tripPanelHeight({ ...phone, passengerEnd: 135, placesEnd: 347 }), 446);
  for (let placesEnd = 200; placesEnd < 600; placesEnd += 1) {
    const height = tripPanelHeight({ ...phone, passengerEnd: 135, placesEnd }) as number;
    assert.ok(height >= 446 && height <= 446 + 34, String(placesEnd));
    assert.ok(height - 129 <= placesEnd || height - 129 >= placesEnd + 34, String(placesEnd));
  }
});

test("tripPanelHeight: half of the page until it is measured", () => {
  assert.equal(tripPanelHeight({ pageHeight: 0, top: 96, footHeight: 0, passengerEnd: 0, placesEnd: 0 }), "50%");
  assert.equal(tripPanelHeight({ ...phone, passengerEnd: 0, placesEnd: 0 }), 446);
});

test("wiring: the offer and the trip page frame the map above the panel", () => {
  const page = readFileSync(new URL("../app/trip/[id].tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const map = page.slice(page.indexOf("<RouteMap"), page.indexOf("/>", page.indexOf("<RouteMap")));
  assert.match(
    map,
    /mapPadding=\{homeMapPadding\(\{\s*pageHeight: \(pageHeight \|\| windowHeight\) \* TRIP_MAP_SHARE,\s*top: controlsEnd,\s*bottom: panelOverMap\(\{ pageHeight, panelHeight \}\),\s*\}\)\}/,
  );
  // Both panels are measured: the offer's and the trip's.
  assert.equal(page.match(/<View\s+onLayout=\{\(e\) => setPanelHeight\(e\.nativeEvent\.layout\.height\)\}\s+style=\{\[styles\.sheet,/g)?.length, 2);
  assert.match(page, /map: \{ height: `\$\{TRIP_MAP_SHARE \* 100\}%`/);
  // Without the trip the page's own words begin below the two buttons too.
  assert.match(page, /styles\.center, \{ backgroundColor: colors\.background, paddingTop: controlsEnd \}/);
});
