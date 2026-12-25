/** On the way to a place: the vehicle and the place, both in view (release 2, drawing 3b). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cameraForBoth, regionForBoth, type CoveredMap, type NorthUpCamera } from "./both-in-view";
import type { MapPoint, MapRegion } from "./map-region";

const place = { latitude: 18.3121, longitude: 121.3214 };
const cos = Math.cos((place.latitude * Math.PI) / 180);
/** So many metres to the north and to the east of the place. */
const away = (north: number, east: number): MapPoint => ({
  latitude: place.latitude + north / 110_600,
  longitude: place.longitude + east / (111_320 * cos),
});
const DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1], [0.8, 0.6], [-0.6, 0.8]] as const;
const DISTANCES = [0, 40, 300, 1_100, 5_000, 20_000];

/** One position a second at 30 km/h, on a road that swings to both sides of the straight line. */
function drive(from: number, to: number, swing: number, position: (vehicle: MapPoint, metres: number) => void) {
  const step = from > to ? -8 : 8;
  for (let metres = from; step < 0 ? metres > to : metres < to; metres += step) {
    position(away(-metres, swing * Math.sin(metres / 160)), metres);
  }
}

// ── The navigation page: a map without padding ─────────────────────────────

const closestZoom = 17.5;
/** What the "Route not loading" card at the top and the foot cover of the map, in dp: text size 1.1 and 1. */
const PAGES: CoveredMap[] = [
  { width: 411, height: 891, top: 190, bottom: 139 },
  { width: 360, height: 640, top: 196, bottom: 149 },
];

/** Where Google's map draws a point while north is up, in dp from the map's top left. */
function onScreen(point: MapPoint, { center, zoom }: NorthUpCamera, { width, height }: CoveredMap) {
  const world = 256 * 2 ** zoom;
  const x = (p: MapPoint) => ((p.longitude + 180) / 360) * world;
  const y = (p: MapPoint) => (0.5 - Math.atanh(Math.sin((p.latitude * Math.PI) / 180)) / (2 * Math.PI)) * world;
  return { x: width / 2 + x(point) - x(center), y: height / 2 + y(point) - y(center) };
}
/** The whole pin is in the free part: the largest is 38 wide. */
function assertFree(point: MapPoint, camera: NorthUpCamera, map: CoveredMap, where: string) {
  const { x, y } = onScreen(point, camera, map);
  const free = x >= 19 && x <= map.width - 19 && y >= map.top + 19 && y <= map.height - map.bottom - 19;
  assert.ok(free, `${where}: ${x.toFixed()}, ${y.toFixed()}`);
}
const freeMiddle = ({ width, height, top, bottom }: CoveredMap) => ({ x: width / 2, y: (top + height - bottom) / 2 });

test("both points are in the free part, from every side and distance, and never too close", () => {
  for (const map of PAGES) {
    for (const [north, east] of DIRECTIONS) {
      for (const metres of DISTANCES) {
        const where = `${map.width} wide, ${metres} m to ${north}, ${east}`;
        const vehicle = away(metres * north, metres * east);
        const camera = cameraForBoth({ vehicle, place, map, closestZoom, shown: null });
        assertFree(vehicle, camera, map, `vehicle, ${where}`);
        assertFree(place, camera, map, `place, ${where}`);
        assert.ok(camera.zoom <= closestZoom, where);
        if (camera.zoom === closestZoom) continue;
        // As large as they fit, with the room round them that every other frame has.
        const [a, b] = [onScreen(vehicle, camera, map), onScreen(place, camera, map)];
        const share = Math.max(Math.abs(a.x - b.x) / map.width, Math.abs(a.y - b.y) / (map.height - map.top - map.bottom));
        assert.ok(Math.abs(share - 1 / 1.6) < 0.01, `${where}: ${share}`);
      }
    }
  }
});

test("two points on the same spot: the middle of the free part, at the closest zoom", () => {
  for (const map of PAGES) {
    const camera = cameraForBoth({ vehicle: place, place, map, closestZoom, shown: null });
    assert.equal(camera.zoom, closestZoom);
    const { x, y } = onScreen(place, camera, map);
    assert.ok(Math.abs(x - freeMiddle(map).x) < 0.5 && Math.abs(y - freeMiddle(map).y) < 0.5, `${x}, ${y}`);
  }
});

test("20 km apart: the whole way fits", () => {
  const [map] = PAGES as [CoveredMap];
  const vehicle = away(-20_000, 0);
  const camera = cameraForBoth({ vehicle, place, map, closestZoom, shown: null });
  // 562 dp for 32 km.
  assert.ok(camera.zoom > 11 && camera.zoom < 12, String(camera.zoom));
  assert.ok(onScreen(vehicle, camera, map).y > onScreen(place, camera, map).y, "north is up");
});

test("no position yet: the place alone; the first position brings both into view", () => {
  const [map] = PAGES as [CoveredMap];
  const alone = cameraForBoth({ vehicle: null, place, map, closestZoom, shown: null });
  assert.equal(alone.zoom, closestZoom);
  assert.ok(Math.abs(onScreen(place, alone, map).y - freeMiddle(map).y) < 0.5);
  const vehicle = away(1_100, 0);
  const both = cameraForBoth({ vehicle, place, map, closestZoom, shown: alone });
  assert.notEqual(both, alone);
  assertFree(vehicle, both, map, "vehicle");
  assertFree(place, both, map, "place");
});

test("the view does not move with every position: only when a point would leave it, or it is twice too wide", () => {
  for (const map of PAGES) {
    /** How far the outermost of the two is from the middle of the free part: 1 is its edge. */
    const outermost = (vehicle: MapPoint, camera: NorthUpCamera) =>
      Math.max(
        ...[vehicle, place].map((p) => {
          const { x, y } = onScreen(p, camera, map);
          const high = (map.height - map.top - map.bottom) / 2;
          return Math.max(Math.abs(x - freeMiddle(map).x) / (map.width / 2), Math.abs(y - freeMiddle(map).y) / high);
        }),
      );
    const changes = (from: number, to: number, swing: number) => {
      let shown: NorthUpCamera | null = null;
      let count = 0;
      drive(from, to, swing, (vehicle, metres) => {
        const next = cameraForBoth({ vehicle, place, map, closestZoom, shown });
        const fresh = cameraForBoth({ vehicle, place, map, closestZoom, shown: null });
        if (shown && next !== shown) {
          count += 1;
          assert.ok(
            outermost(vehicle, shown) > 0.8 || fresh.zoom - shown.zoom > 0.99,
            `${metres} m: ${outermost(vehicle, shown)}, zoom ${shown.zoom} to ${fresh.zoom}`,
          );
        }
        shown = next;
        // One step of the zoom is twice as wide.
        assert.ok(fresh.zoom - shown.zoom < 1.01, `${metres} m: zoom ${shown.zoom}, and ${fresh.zoom} would do`);
        assertFree(vehicle, shown, map, `vehicle at ${metres} m`);
        assertFree(place, shown, map, `place at ${metres} m`);
      });
      return count;
    };
    // 188 positions on the way there, also on a winding road; 363 on the way off.
    assert.ok(changes(1_500, 0, 0) <= 3, "to the place");
    assert.ok(changes(1_500, 0, 300) <= 4, "to the place, winding");
    assert.ok(changes(100, 3_000, 0) <= 20, "away from it");
  }
});

test("a card that grows moves the view only when it would cover a point", () => {
  const [map] = PAGES as [CoveredMap];
  const vehicle = away(-1_100, 0);
  const shown = cameraForBoth({ vehicle, place, map, closestZoom, shown: null });
  // The place is the upper point, 105 dp under the card.
  assert.equal(cameraForBoth({ vehicle, place, map: { ...map, top: map.top + 23 }, closestZoom, shown }), shown);
  const taller = { ...map, top: map.top + 78 };
  const moved = cameraForBoth({ vehicle, place, map: taller, closestZoom, shown });
  assert.notEqual(moved, shown);
  assertFree(place, moved, taller, "place");
  assertFree(vehicle, moved, taller, "vehicle");
});

test("the largest text on a small phone leaves nothing free: still a view, not nonsense", () => {
  const camera = cameraForBoth({
    vehicle: away(-1_100, 0),
    place,
    map: { width: 360, height: 640, top: 377, bottom: 237 },
    closestZoom,
    shown: null,
  });
  assert.ok(camera.zoom > 12 && camera.zoom <= closestZoom, String(camera.zoom));
  assert.ok(Math.abs(camera.center.latitude - place.latitude) < 0.05);
});

// ── The trip page: a map whose padding keeps a region in its free part ──────

const closest = { latitudeDelta: 0.003, longitudeDelta: 0.003 };
/** What the top buttons and a panel of half a page cover of the map: text size 1.1 and 1. */
const TRIP_MAPS: CoveredMap[] = [
  { width: 411, height: 463, top: 100, bottom: 34 },
  { width: 360, height: 333, top: 88, bottom: 13 },
];

/** The map fits the region in its free part. How far a point is then from the middle, as a share: 0.5 is the edge. */
function fromMiddle(point: MapPoint, region: MapRegion, map: CoveredMap): number {
  const high = map.height - map.top - map.bottom;
  const latPerDp = Math.max(region.latitudeDelta / high, (region.longitudeDelta * cos) / map.width);
  return Math.max(
    Math.abs(point.latitude - region.latitude) / latPerDp / high,
    (Math.abs(point.longitude - region.longitude) * cos) / latPerDp / map.width,
  );
}

test("the trip map: both points in the free part with room round them, and never closer than the street", () => {
  for (const map of TRIP_MAPS) {
    for (const [north, east] of DIRECTIONS) {
      for (const metres of DISTANCES) {
        const vehicle = away(metres * north, metres * east);
        const region = regionForBoth({ vehicle, place, map, closest, shown: null });
        const where = `${map.width} wide, ${metres} m to ${north}, ${east}`;
        const far = Math.max(fromMiddle(vehicle, region, map), fromMiddle(place, region, map));
        assert.ok(far <= 1 / 3.2 + 1e-6, `${where}: ${far}`);
        assert.ok(region.latitudeDelta >= 0.003 && region.longitudeDelta >= 0.003, where);
        // Far enough apart for more than the street: as large as they fit.
        if (metres >= 1_100) assert.ok(Math.abs(far - 1 / 3.2) < 1e-6, `${where}: ${far}`);
      }
    }
    // At the pickup, and without a position: what the map shows today when it is asked for the street round one point.
    for (const vehicle of [place, null]) {
      const region = regionForBoth({ vehicle, place, map, closest, shown: null });
      assert.deepEqual([region.latitude, region.longitude, region.latitudeDelta], [place.latitude, place.longitude, 0.003]);
    }
  }
});

test("the trip map stays while both are well inside its free part, also on a winding road", () => {
  for (const map of TRIP_MAPS) {
    for (const swing of [0, 300]) {
      let shown: MapRegion | null = null;
      let changes = -1;
      drive(1_500, 0, swing, (vehicle, metres) => {
        const next = regionForBoth({ vehicle, place, map, closest, shown });
        if (next !== shown) changes += 1;
        shown = next;
        const far = Math.max(fromMiddle(vehicle, next, map), fromMiddle(place, next, map));
        assert.ok(far <= 0.42 + 1e-6, `${metres} m: ${far}`);
        const wide = next.latitudeDelta / regionForBoth({ vehicle, place, map, closest, shown: null }).latitudeDelta;
        assert.ok(wide < 2.01, `${metres} m: ${wide} times as wide as it has to be`);
      });
      // Of 188 positions.
      assert.ok(changes <= 4, `${map.width} wide, swing ${swing}: ${changes}`);
      // At the pickup it is near the street again.
      assert.ok((shown as unknown as MapRegion).latitudeDelta <= 0.006);
    }
  }
});

// ── Wiring ──────────────────────────────────────────────────────────────────

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("wiring: on the way to the pickup the trip map keeps the vehicle and the pickup in view", () => {
  assert.match(read("../app/trip/[id].tsx"), /followDriver=\{isAccepted \? "with_pickup" : isRunning\}/);
  const map = read("../components/RouteMap.tsx");
  assert.match(
    map,
    /followDriver === "with_pickup" && driver && pickup && size\?\.width\s*\? regionForBoth\(\{\s*vehicle: driver,\s*place: pickup,\s*map: \{ \.\.\.size, top: mapPadding\?\.top \?\? 0, bottom: mapPadding\?\.bottom \?\? 0 \},\s*closest: streetRegion\(pickup\),\s*shown: bothFrame\.current,\s*\}\)\s*: null;/,
  );
  assert.match(map, /onLayout=\{\(e\) => \{\s*camera\.onLayout\(e\);\s*setSize\(e\.nativeEvent\.layout\);\s*\}\}/);
  // A frame like the others, so it is set again when the panel changes size; the vehicle alone is followed without one.
  assert.match(map, /const initialRegion =\s*bothFrame\.current \?\?/);
  assert.match(map, /const frame = followDriver && driver && !bothFrame\.current \? null : initialRegion;/);
  assert.match(map, /if \(!followDriver \|\| frame \|\| !following \|\| !driver/);
});

test("wiring: a finger on the trip map stops it; the round button and an accepted ride bring the view back", () => {
  const map = read("../components/RouteMap.tsx");
  // A zoom stops this view like a drag, also before the first position: then the round button is green.
  assert.match(map, /movedFrom\.current = frame && places;[^}]*if \(followDriver === "with_pickup"\) setFollowing\(false\);/);
  // Only this view: on Home a pinch before the first position leaves the following on, as before.
  assert.match(read("../app/(tabs)/index.tsx"), /<RouteMap\n[^>]*\n\s+followDriver\n/);
  assert.match(map, /setFollowing\(true\);\s*movedFrom\.current = null;\s*camera\.animateToRegion\(frame \?\? streetRegion\(driver\), 400\);/);
  // Before the frame is set, so that accepting a ride shows the way also after a finger moved the offer's map.
  const reset = map.search(/useEffect\(\(\) => \{\s*movedFrom\.current = null;\s*\}, \[followDriver\]\);/);
  assert.ok(reset > 0 && reset < map.indexOf("[mapReady, frameKey]"));
});

test("wiring: without a road the navigation map shows both between its cards, with north up", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  assert.match(nav, /const hasRoute = active !== null && active\.route\.leg === desiredLeg;/);
  const effect = nav.slice(nav.indexOf("if (!following) bothView.current = null;"), nav.indexOf("const recenter ="));
  assert.match(
    effect,
    /destination && page\?\.width && !hasRoute\s*\? cameraForBoth\(\{\s*vehicle: fix && \{ latitude: fix\.lat, longitude: fix\.lon \},\s*place: \{ latitude: destination\.lat, longitude: destination\.lon \},\s*map: \{ \.\.\.page, top: topCovered, bottom: bottomCovered \},\s*closestZoom: NAV_ZOOM,\s*shown: bothView\.current,\s*\}\)\s*: null;/,
  );
  // A line on the map keeps the view in the direction of travel, also off the road without signal:
  // beside it the vehicle is off and on again all the time, and the two views would take turns.
  assert.doesNotMatch(effect, /routeProblem|offRoute/);
  assert.match(effect, /if \(both && both === bothView\.current\) return;/);
  assert.match(effect, /\? \{ \.\.\.both, heading: 0, pitch: 0 \}/);
  // A road: today's view, in the direction of travel.
  assert.match(effect, /heading,\s*pitch: 0,\s*zoom: NAV_ZOOM/);
  // The next leg, a card that grows and a route that comes or goes count, not only a new position.
  for (const cause of ["destination?.lat", "destination?.lon", "hasRoute", "page", "topCovered", "bottomCovered", "following", "mapReady"]) {
    assert.ok(effect.slice(effect.lastIndexOf("}, [")).includes(cause), cause);
  }
  // A pinch stops it too: this view is not set again at every position.
  assert.match(nav, /onPanDrag=\{following \? \(\) => setFollowing\(false\) : undefined\}/);
  assert.match(nav, /if \(e\.nativeEvent\.isGesture && bothView\.current\) setFollowing\(false\);/);
  // What the cards cover is measured, so large text counts.
  assert.match(nav, /onLayout=\{\(e\) => setPage\(e\.nativeEvent\.layout\)\}/);
  assert.match(nav, /onLayout=\{\(e\) => setTopCovered\(e\.nativeEvent\.layout\.y \+ e\.nativeEvent\.layout\.height\)\}\s+style=\{\[styles\.topWrap,/);
  assert.match(nav, /onLayout=\{\(e\) => setBottomCovered\(e\.nativeEvent\.layout\.height\)\}\s+style=\{styles\.bottomWrap\}/);
});
