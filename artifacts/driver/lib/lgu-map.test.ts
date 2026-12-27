/** The LGU driver's map: road lines, dashed joins and distances (release 2, D20). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { decodeRoutePolyline, type PublicServiceMap } from "@workspace/api-client-react";
import * as m from "./lgu-map";
import { etrikeLguStops } from "./etrike-route-map";
import { regionFor } from "./map-region";
import { etrikeRoad, mapRoads } from "./map-routes";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
/** Metres east and north of a place in Luna. */
const at = (east: number, north = 0) => ({
  latitude: 18.3 + north / 111_194.93,
  longitude: 121.3 + east / (111_194.93 * Math.cos((18.3 * Math.PI) / 180)),
});
const stop = (lat: number | null, lon: number | null) => ({ lat, lon });
const near = (actual: number, expected: number, by = 2) =>
  assert.ok(Math.abs(actual - expected) <= by, `${actual} is not about ${expected}`);

const ROAD = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";
const A = stop(18.1, 121.1);
const B = stop(18.2, 121.2);
const C = stop(18.3, 121.3);
const D = stop(18.4, 121.4);
const E = stop(18.5, 121.5);
const p = (s: { lat: number | null; lon: number | null }) => ({ latitude: s.lat!, longitude: s.lon! });

test("a stop without a pin breaks the dashes; it is never bridged", () => {
  assert.deepEqual(m.joinedSegments([A, B, C]), [[p(A), p(B), p(C)]]);
  assert.deepEqual(m.joinedSegments([A, B, stop(null, null), D, E]), [[p(A), p(B)], [p(D), p(E)]]);
  assert.deepEqual(m.joinedSegments([A, stop(null, null), C, stop(18.4, null)]), [], "no two neighbours with a pin");
  assert.deepEqual(m.joinedSegments([A, {}, C, D]), [[p(C), p(D)]]);
  assert.deepEqual(m.joinedSegments([A, stop(95, 121), stop(Number.NaN, 121)]), []);
  assert.deepEqual(m.joinedSegments([A]), []);
  assert.deepEqual(m.joinedSegments([]), []);
});

test("an e-trike loop also joins its last stop to its first", () => {
  assert.deepEqual(m.joinedSegments([A, B, C], { loop: true }), [[p(A), p(B), p(C), p(A)]]);
  assert.deepEqual(m.joinedSegments([A, B, stop(null, null)], { loop: true }), [[p(A), p(B)]]);
  assert.deepEqual(m.joinedSegments([A, B], { loop: true }), [[p(A), p(B)]], "not drawn twice");
});

test("the real road stays whole when stops have no pin", () => {
  const stops = [A, stop(null, null), stop(null, null), D];
  assert.deepEqual(m.runLine({ polyline: ROAD, stops }), [{ points: decodeRoutePolyline(ROAD), style: "road" }]);
  assert.deepEqual(m.runLine({ polyline: ROAD, stops: [] }).map((l) => l.style), ["road"]);
});

test("no road, or a broken one: dashes, never a solid line", () => {
  const stops = [A, B, stop(null, null), D, E];
  // None, one point only, or not a place on Earth.
  for (const polyline of [null, "", "_p~iF~ps|U", "_ibE_ibE~~~~~~"]) {
    assert.deepEqual(
      m.runLine({ polyline, stops }),
      [
        { points: [p(A), p(B)], style: "joined" },
        { points: [p(D), p(E)], style: "joined" },
      ],
      String(polyline),
    );
  }
});

test("old server: its e-trike line is a road, no line is dashes round the loop", () => {
  const stops = [
    { id: 1, name: "Market", sequence: 1, lat: 18.1, lon: 121.1, isEnd: true, directionLabel: "", waitingCount: 0 },
    { id: 2, name: "Gym", sequence: 2, lat: 18.2, lon: 121.2, isEnd: false, directionLabel: "", waitingCount: 0 },
    { id: 3, name: "School", sequence: 3, lat: 18.3, lon: 121.3, isEnd: true, directionLabel: "", waitingCount: 0 },
  ];
  const styles = (polyline: string | null) => {
    const older = { ejeep: null, etrikeRoutes: [{ id: 7, name: "Route 1", polyline, stops }] } as unknown as PublicServiceMap;
    const road = etrikeRoad(mapRoads({ missing: true, older }), { id: 7, stops });
    return m.runLine({ polyline: road?.polyline ?? null, stops, loop: true });
  };
  assert.deepEqual(styles(ROAD).map((l) => l.style), ["road"]);
  assert.deepEqual(styles(null).map((l) => [l.style, l.points.length]), [["joined", 4]]);
});

test("alongLine: how far along the line, and how far from it", () => {
  const line = [at(0), at(1000), at(1000, 500)];
  const middle = m.alongLine(line, at(400, 30))!;
  near(middle.alongM, 400);
  near(middle.offM, 30);
  const corner = m.alongLine(line, at(1040, 200))!;
  near(corner.alongM, 1200);
  near(corner.offM, 40);
  near(m.alongLine(line, at(-50))!.alongM, 0);
  near(m.alongLine(line, at(-50))!.offM, 50);
  assert.equal(m.alongLine([at(0)], at(0)), null);
  assert.equal(m.alongLine([], at(0)), null);
  // The same point twice in a row is not a division by zero.
  near(m.alongLine([at(0), at(0), at(100)], at(60))!.alongM, 60);
});

test("metersAhead: along the road, and 'passed' behind the e-jeep", () => {
  const line = [at(0), at(1000), at(1000, 500)];
  const round = m.metersAhead(line, at(800), at(1000, 300));
  near(round.m, 500);
  assert.equal(round.passed, false);
  const behind = m.metersAhead(line, at(800), at(600));
  near(behind.m, 200);
  assert.equal(behind.passed, true);
  // A phone's position jumps a few metres: beside the e-jeep is not passed.
  assert.equal(m.metersAhead(line, at(810), at(800)).passed, false);
  assert.equal(m.distanceText(m.metersAhead(line, at(810), at(800)).m), "here");
});

test("metersAhead: without a line, or away from it, the straight distance and never 'passed'", () => {
  const line = [at(0), at(1000)];
  for (const [l, me, metres] of [
    [null, at(0), 300],
    [[], at(0), 300],
    [line, at(600, 400), 500], // 400 m from the road, past the target
  ] as const) {
    const found = m.metersAhead(l && [...l], me, at(300));
    near(found.m, metres);
    assert.equal(found.passed, false);
  }
  // Never nearer than the straight distance: 80 m beside the road is not "here".
  near(m.metersAhead(line, at(300, 80), at(300)).m, 80);
});

test("metersAhead: on a road driven both ways, nobody is 'passed' by mistake", () => {
  // Out 1000 m and back on the same road.
  const line = [at(0), at(1000), at(0)];
  const homeward = m.metersAhead(line, at(300), at(100));
  near(homeward.m, 200);
  assert.equal(homeward.passed, false);
  near(m.metersAhead(line, at(300), at(500)).m, 200);
  // The same with the line in short pieces, as the server sends it.
  const out = Array.from({ length: 51 }, (_, i) => at(i * 20));
  const fine = [...out, ...out.slice(0, -1).reverse()];
  near(m.metersAhead(fine, at(300), at(100)).m, 200);
  assert.equal(m.metersAhead(fine, at(300), at(100)).passed, false);
  // One way, 80 m beside the road: still passed.
  assert.equal(m.metersAhead(out, at(300, 80), at(240, 80)).passed, true);
});

test("metersAhead on a loop: what is behind comes round again, and is never 'passed'", () => {
  // A square of 4 x 500 m, back to its first corner, as the server draws an e-trike route.
  const line = [at(0), at(500), at(500, 500), at(0, 500), at(0)];
  const loop = { loop: true };
  // 100 m before the start; someone waits 200 m after it.
  const round = m.metersAhead(line, at(0, 100), at(200), loop);
  near(round.m, 300);
  assert.equal(round.passed, false);
  assert.equal(m.metersAhead(line, at(0, 100), at(200)).passed, true, "one way: behind");
  // Just behind: the whole way round.
  const behind = m.metersAhead(line, at(300), at(200), loop);
  near(behind.m, 1900);
  assert.equal(behind.passed, false);
  // Ahead, and beside the vehicle: the same as one way.
  near(m.metersAhead(line, at(100), at(400), loop).m, 300);
  assert.equal(m.distanceText(m.metersAhead(line, at(210), at(200), loop).m), "here");
});

test("metresInFront: for the voice, only a place that the road says is still in front", () => {
  const line = [at(0), at(1000)];
  const inFront = (me: number, place: number, road: typeof line | null = line) =>
    m.metresInFront(m.metersAhead(road, at(me), at(place)));
  near(inFront(200, 500)!, 300);
  near(inFront(490, 500)!, 10);
  // A few metres behind is not "passed" yet, and not in front any more.
  assert.equal(m.metersAhead(line, at(515), at(500)).passed, false);
  assert.equal(inFront(515, 500), null);
  assert.equal(inFront(700, 500), null);
  assert.equal(inFront(200, 500, null), null, "no road");
  assert.equal(m.metresInFront(null), null);
  // Out and back on one road: just behind, whatever the other half of the road says.
  assert.equal(inFront(510, 500, [at(0), at(1000), at(0)]), null);
});

test("metersAhead: says whether the road was measured, so that nobody shows a straight distance as the way to drive", () => {
  const line = [at(0), at(1000)];
  assert.equal(m.metersAhead(line, at(200), at(700)).byRoad, true);
  assert.equal(m.metersAhead(line, at(700), at(200)).byRoad, true);
  assert.equal(m.metersAhead(null, at(200), at(700)).byRoad, false);
  assert.equal(m.metersAhead(line, at(200, 400), at(700)).byRoad, false, "away from the road");
  assert.equal(m.metersAhead(line, at(200), at(700, 600)).byRoad, false, "a pin that is not on this road");
  // Only a place that is still to come has metres to drive.
  assert.equal(m.metresToDrive(m.metersAhead(line, at(200), at(700))) !== null, true);
  near(m.metresToDrive(m.metersAhead(line, at(200), at(700)))!, 500);
  assert.equal(m.metresToDrive(m.metersAhead(line, at(700), at(200))), null, "behind");
  assert.equal(m.metresToDrive(m.metersAhead(null, at(200), at(700))), null);
  assert.equal(m.metresToDrive(null), null);
});

// An e-trike route on one road, out and back: Market at 0 m, Gym at 500 m, School at 1000 m where it turns, and the
// Gym's other side on the way home.
const OUT = Array.from({ length: 51 }, (_, i) => at(i * 20));
const OUT_AND_BACK = [...OUT, ...OUT.slice(0, -1).reverse()];
const pinAt = (east: number, north = 0) => ({ lat: at(east, north).latitude, lon: at(east, north).longitude });
const MARKET_GYM_SCHOOL = [pinAt(0), pinAt(500), pinAt(1000), pinAt(480)];

/** The way to the next stop, or to `place` before it. All in metres from the Market; `from`: where the e-trike was before. */
const legWay = (next: number, me: number, from: number | null, place?: number, stops = MARKET_GYM_SCHOOL) => {
  const leg = m.loopLeg(OUT_AND_BACK, stops, next)!;
  const atM = m.placeOnLeg(leg, at(me), from === null ? null : at(from));
  return atM === null ? null : m.wayOnLeg(leg, atM, at(me), place === undefined ? leg.next : at(place));
};

test("a loop on one road, out and back: the way to the next stop, not to its place on the other half", () => {
  const cases: [number, number, number, number][] = [
    [1, 300, 250, 200], // out, to the Gym
    [2, 800, 750, 200], // out, to the School
    [3, 900, 950, 420], // home, to the Gym's other side
    [0, 300, 350, 300], // home, to the Market
  ];
  for (const [next, me, from, metres] of cases) {
    const way = legWay(next, me, from)!;
    near(way.m, metres);
    assert.deepEqual([way.passed, way.byRoad], [false, true]);
  }
  // Reached 60 m before its pin: the rest of that way is still to drive.
  near(legWay(2, 450, 400)!.m, 550);
});

test("on a loop a stop that was driven past is passed, also when the e-trike comes back on the same road", () => {
  // The server has not heard of the Gym yet: it is still the next stop.
  assert.equal(legWay(1, 600, 550)!.passed, true);
  assert.equal(legWay(1, 520, 480)!.passed, false, "beside it");
  // On the way home, 100 m from the Gym again, but driving away from it.
  assert.equal(legWay(1, 400, 450)!.passed, true);
});

test("someone on the road before the next stop: ahead, then passed, never ahead again on the way back", () => {
  near(legWay(2, 600, 550, 700)!.m, 100);
  assert.equal(legWay(2, 600, 550, 700)!.passed, false);
  assert.equal(legWay(2, 760, 700, 700)!.passed, true);
  assert.equal(legWay(2, 720, 680, 700)!.passed, false, "beside them");
  // They stand on another part of the loop.
  assert.equal(legWay(1, 100, 50, 700), null);
});

test("between two stops that are both on the way there and back, only the way it drives says how far", () => {
  // No stop where the road turns: from 500 m out to 480 m on the way home.
  const noEnd = [pinAt(0), pinAt(500), pinAt(480)];
  near(legWay(2, 800, 750, undefined, noEnd)!.m, 720);
  near(legWay(2, 800, 850, undefined, noEnd)!.m, 320);
  assert.equal(legWay(2, 800, null, undefined, noEnd), null, "standing since the app opened: not known");
});

test("a loop that is not one road twice, and one that is not these stops' road", () => {
  const square = [at(0), at(500), at(500, 500), at(0, 500), at(0)];
  const stops = [pinAt(0), pinAt(500, 100), pinAt(100, 500)];
  const way = (next: number, me: ReturnType<typeof at>) => {
    const leg = m.loopLeg(square, stops, next)!;
    const atM = m.placeOnLeg(leg, me, null);
    return atM === null ? null : m.wayOnLeg(leg, atM, me, leg.next);
  };
  near(way(1, at(400))!.m, 200);
  near(way(2, at(500, 400))!.m, 500);
  near(way(0, at(0, 300))!.m, 300, 5);
  assert.equal(way(1, at(500, 300))!.passed, true);
  assert.equal(way(1, at(250, 250)), null, "not on the road");
  assert.equal(m.loopLeg(null, stops, 1), null);
  assert.equal(m.loopLeg(square, stops, -1), null, "no next stop yet");
  assert.equal(m.loopLeg(square, [stops[0], stops[2], stops[1]], 1), null, "driven in another order");
  assert.equal(m.loopLeg(square, [stops[0], { lat: null, lon: null }, stops[2]], 2), null, "a stop without a pin");
});

test("trailStep: where the vehicle came from, not every jump of the position", () => {
  const start = m.trailStep(m.NO_TRAIL, at(0));
  assert.equal(start.from, null, "it has not moved yet");
  assert.equal(m.trailStep(start, at(20)), start, "the same while it stands");
  const moved = m.trailStep(start, at(35));
  assert.deepEqual(moved.from, at(0));
  assert.equal(m.trailStep(moved, at(50)), moved);
  assert.deepEqual(m.trailStep(moved, at(0)).from, at(35), "it turned round");
  // Without a position nobody knows where it drove in the meantime.
  assert.equal(m.trailStep(moved, null), m.NO_TRAIL);
  assert.equal(m.trailStep(m.NO_TRAIL, null), m.NO_TRAIL);
});

test("distanceText: plain and round", () => {
  assert.equal(m.distanceText(24), "here");
  assert.equal(m.distanceText(30), "30 m");
  assert.equal(m.distanceText(118), "120 m");
  assert.equal(m.distanceText(994), "990 m");
  assert.equal(m.distanceText(997), "1.0 km");
  assert.equal(m.distanceText(1240), "1.2 km");
});

test("mapFocus: follows from the start, a pan stops it, no position shows the route", () => {
  assert.equal(m.mapFocus("follow", true), "me");
  assert.equal(m.mapFocus("follow", false), "route");
  assert.equal(m.mapFocus("route", true), "route");
  assert.equal(m.mapFocus("moved", true), null, "the driver's own view stays");
  assert.equal(m.mapFocus("moved", false), null);
});

test("stopLabel: what a screen reader says", () => {
  const s = { key: "2", ordinal: 2, coordinate: p(A), title: "Market", state: "next", badge: 3 } as const;
  assert.equal(m.stopLabel(s, "etrike"), "Stop 2, Market, next stop, 3 waiting");
  assert.equal(m.stopLabel({ ...s, state: "passed", badge: 0 }, "ejeep"), "Stop 2, Market, passed");
  assert.equal(m.stopLabel({ ...s, state: "later" }, "ejeep"), "Stop 2, Market, 3 booked");
  assert.equal(m.stopLabel({ ...s, state: "lastReached", badge: null }, "etrike"), "Stop 2, Market, last reached");
});

test("etrikeLguStops: the stop list's order, state and counts; an unknown count is no badge", () => {
  const s = (id: number, sequence: number, waitingCount: number | null, lat = 18.3) => ({
    id, name: `Stop ${id}`, sequence, lat, lon: 121.3, isEnd: false, directionLabel: "", waitingCount,
  });
  const stops = etrikeLguStops([s(3, 3, null), s(1, 1, 0), s(4, 4, 2, Number.NaN), s(2, 2, 5)], 1);
  assert.deepEqual(
    stops.map((k) => [k.key, k.ordinal, k.title, k.state, k.badge]),
    [
      ["1", 1, "Stop 1", "lastReached", 0],
      ["2", 2, "Stop 2", "next", 5],
      ["3", 3, "Stop 3", stops[2].state, null],
    ],
    "a stop without a usable place keeps its number but has no pin",
  );
  assert.deepEqual(stops[0].coordinate, { latitude: 18.3, longitude: 121.3 });
});

test("LguRouteMap: a light map, also on a phone in dark mode", () => {
  const map = read("../components/LguRouteMap.tsx");
  assert.match(map, /mapType="standard"/);
  assert.match(map, /userInterfaceStyle="light"/);
  assert.match(map, /customMapStyle=\{LIGHT_MAP_STYLE\}/);
  assert.match(map, /mapPadding=\{padding\}/);
  assert.doesNotMatch(map, /satellite|hybrid|downloaded/i);
});

test("LguRouteMap: dashes for a join, a dark edge under the road, and its source named", () => {
  const map = read("../components/LguRouteMap.tsx");
  const joined = map.slice(map.indexOf('style === "joined"'), map.indexOf("edgeWidth"));
  // Android scales the width of a line to the screen, but takes the dashes in its own pixels.
  assert.match(map, /const DASHES = lguRoute\.joined\.dashPattern\.map\(\(dp\) => PixelRatio\.getPixelSizeForLayoutSize\(dp\)\);/);
  assert.match(joined, /lineDashPattern=\{DASHES\}/);
  assert.ok(map.indexOf("strokeWidth={lguRoute.edgeWidth}") > 0);
  assert.match(map, /line\.some\(\(l\) => l\.style === "road"\)/);
  assert.match(map, /\{MAP_ATTRIBUTION\}/);
  assert.equal(m.MAP_ATTRIBUTION, "© OpenStreetMap contributors");
});

test("LguRouteMap: pins are drawn once, and again only when what they show changed", () => {
  const map = read("../components/LguRouteMap.tsx");
  assert.match(map, /key=\{`\$\{stop\.key\}\|\$\{stop\.ordinal\}\|\$\{stop\.state\}\|\$\{stop\.badge\}`\}/);
  assert.match(map, /key=\{`\$\{person\.id\}\|\$\{person\.label\}\|\$\{person\.isLive\}\|\$\{person\.avatarVersion\}`\}/, "a removed photo leaves the map");
  // The photo: live until it has loaded, then frozen; the same request as before.
  assert.match(map, /tracksViewChanges=\{!!avatar\.data\?\.avatarUrl && !loaded\}/);
  assert.match(map, /queryKey: \["passenger-avatar", person\.reservationId, person\.avatarVersion\]/);
  assert.match(map, /setLoaded\(false\);\s*\}, \[person\.avatarVersion\]\)/);
  assert.match(map, /<LguVehiclePin mode=\{kind\} \/>/);
});

test("pins with our own picture are drawn until they are laid out, never frozen from the first moment", () => {
  // Android took the picture before the pin had a size: no stop pins, and a vehicle without its icon.
  const pin = read("../components/PinMarker.tsx");
  assert.match(pin, /tracksViewChanges=\{tracksViewChanges \|\| drawn\?\.look !== look \|\| drawn\.draws\}/);
  const map = read("../components/LguRouteMap.tsx");
  const charging = read("../app/(tabs)/charging.tsx");
  assert.equal(map.match(/<PinMarker\b/g)!.length, 3, "stops, people and the driver's own vehicle");
  assert.doesNotMatch(map, /<Marker\b/);
  assert.match(charging, /<PinMarker\b[^<]*>\s*<LguVehiclePin mode="ejeep" \/>/);
  for (const source of [map, charging]) assert.doesNotMatch(source, /tracksViewChanges=\{false\}/);
  // A photo that has just loaded is drawn for a moment more, as it fades in.
  assert.match(map, /look=\{String\(loaded\)\}/);
});

test("no map of the app draws its pins without end: that empties the battery", () => {
  const files = ["../app/", "../components/"].flatMap((dir) =>
    readdirSync(new URL(dir, import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => dir + file.replace(/\\/g, "/")),
  );
  const maps = files.filter((file) => /<(?:Pin)?Marker\b/.test(read(file)));
  assert.ok(maps.length >= 5, maps.join());
  for (const file of maps.filter((name) => !name.endsWith("/PinMarker.tsx"))) {
    // A plain marker is Google's own pin, with nothing inside: our own pictures are for PinMarker.
    for (const [marker] of read(file).matchAll(/<Marker\b(?:=>|[^>])*>/g)) assert.match(marker, /\/>$/, file);
  }
});

test("trip and navigation maps: a pin is drawn again when its picture changes, and the vehicle still turns", () => {
  const pins = (file: string) => [...read(file).matchAll(/<PinMarker\b[\s\S]*?\n\s*>/g)].map(([pin]) => pin);
  const trip = pins("../components/RouteMap.tsx");
  assert.equal(trip.length, 5, "pickup, drop-off, a shared place, the vehicle, vehicles nearby");
  assert.match(trip[3]!, /look=\{driverIcon\}/);
  assert.match(trip[3]!, /\n\s*flat\n/);
  assert.match(trip[4]!, /look=\{d\.icon \?\? DEFAULT_VEHICLE_ICON\}/);
  const navigation = pins("../app/trip/[id]/navigate.tsx");
  assert.equal(navigation.length, 2, "where to go, and the vehicle");
  // Its colour and its icon go with the leg.
  assert.match(navigation[0]!, /look=\{String\(desiredLeg\)\}/);
  // Turning moves the picture, it does not draw a new one.
  assert.match(navigation[1]!, /\n\s*flat\n\s*rotation=\{headingRef\.current\}/);
  assert.doesNotMatch(navigation[1]!, /look=/);
});

test("the icon fonts of the pins are loaded before the first screen, and a font that fails does not hold it back", () => {
  const layout = read("../app/_layout.tsx");
  const fonts = layout.match(/useFonts\(\{[\s\S]*?\}\)/)?.[0] ?? "";
  assert.match(fonts, /Inter_700Bold,/);
  assert.match(fonts, /\.\.\.Feather\.font,/);
  assert.match(fonts, /\.\.\.MaterialCommunityIcons\.font,/);
  assert.match(layout, /if \(!fontsLoaded && !fontError\) return null;/);
});

test("LguRouteMap: a pan stops following; two large buttons, follow and whole route", () => {
  const map = read("../components/LguRouteMap.tsx");
  assert.match(map, /onPanDrag=\{view === "moved" \? undefined : \(\) => setView\("moved"\)\}/);
  assert.match(map, /accessibilityLabel="Show the whole route"/);
  assert.match(map, /Follow your \$\{kind === "ejeep" \? "e-jeep" : "e-trike"\} on the map/);
  assert.match(map, /width: minTarget,\s*height: minTarget,/);
  assert.match(read("../constants/theme.ts"), /minTarget = 48/);
});

test("LguRouteMap: with nothing to show yet it opens at the last known place, not in the hills", () => {
  // No stops and no line: a driver without a trip.
  assert.deepEqual(regionFor([], p(A)), { ...p(A), latitudeDelta: 0.05, longitudeDelta: 0.05 });
  assert.deepEqual(regionFor([p(B)], p(A)), regionFor([p(B)]), "a route is framed as before");
  const map = read("../components/LguRouteMap.tsx");
  // Not while the vehicle is on the map: the last known place moves along with it, and the map would too.
  assert.match(map, /const start = me \? undefined : \(near \?\? undefined\);/);
  assert.match(map, /const wholeRoute = regionFor\(me \? \[\.\.\.route, me\] : route, start\);/);
  assert.match(map, /`\$\{regionKey\(regionFor\(route, start\)\)\}\|\$\{me !== null\}`/);
  for (const panel of ["FixedLoopOperatorPanel", "EtrikeRoutePanel"]) {
    assert.match(read(`../components/${panel}.tsx`), /<LguRouteMap\b[^>]*\n\s*me=\{position\.point\}\n\s*near=\{position\.near\}\n/, panel);
  }
});

test("LguRouteMap: never asks for the location and sends nothing", () => {
  const map = read("../components/LguRouteMap.tsx");
  assert.doesNotMatch(map, /expo-location|requestForegroundPermissions|showsUserLocation|useDriverStatus/);
});

test("a bubble has the stop's name first, then what else the pin says", () => {
  assert.equal(m.besidesName("Stop 3, Luna Plaza, next stop, 2 waiting", "Luna Plaza"), "Stop 3, next stop, 2 waiting");
  assert.equal(m.besidesName("Luna Plaza", "Luna Plaza"), undefined);
  assert.equal(m.besidesName(undefined, "Luna Plaza"), undefined);
});
