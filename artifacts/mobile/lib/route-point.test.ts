import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRouteLine,
  classifyPoint,
  pickRoutePoint,
  snapToRoute,
  walkText,
  type LatLon,
  type RouteLine,
} from "./route-point";

// Points are given in metres east and north of a corner near Pudtol.
const ORIGIN = { lat: 18.2, lon: 121.37 };
const M_LAT = (Math.PI / 180) * 6_371_000;
const M_LON = M_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180);
const at = (east: number, north: number): LatLon => ({
  lat: ORIGIN.lat + north / M_LAT,
  lon: ORIGIN.lon + east / M_LON,
});

/** Google encoding, precision 5, as the server sends it. */
function encode(points: LatLon[]): string {
  let last = [0, 0];
  let out = "";
  for (const p of points) {
    const now = [Math.round(p.lat * 1e5), Math.round(p.lon * 1e5)];
    for (let i = 0; i < 2; i++) {
      const delta = now[i]! - last[i]!;
      let v = delta < 0 ? ~(delta << 1) : delta << 1;
      while (v >= 0x20) {
        out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
        v >>= 5;
      }
      out += String.fromCharCode(v + 63);
    }
    last = now;
  }
  return out;
}

function line(
  points: [number, number][],
  measures: number[],
  options: { closed?: boolean; pinned?: boolean[]; lengthM?: number } = {},
): RouteLine | null {
  let lengthM = 0;
  for (let i = 1; i < points.length; i++) {
    lengthM += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  }
  return buildRouteLine(
    {
      polyline: encode(points.map(([e, n]) => at(e, n))),
      lengthM: options.lengthM ?? lengthM,
      stopMeasuresM: measures,
      stopPinned: options.pinned ?? measures.map(() => true),
    },
    measures.map((_, i) => `s${i + 1}`),
    options.closed ?? false,
  );
}
const near = (actual: number, expected: number, by = 3) =>
  assert.ok(Math.abs(actual - expected) <= by, `${actual} is not about ${expected}`);

/** 3 km straight east, stops every kilometre. */
const straight = line([[0, 0], [1000, 0], [2000, 0], [3000, 0]], [0, 1000, 2000, 3000])!;

test("a point beside the road snaps onto it, between the right stops", () => {
  const [point, ...rest] = snapToRoute(straight, at(1400, 60));
  assert.equal(rest.length, 0);
  near(point!.distanceM, 60);
  near(point!.alongM, 1400);
  assert.equal(point!.afterStop, 1);
  // The place that is sent to the server lies on the line itself.
  const [again] = snapToRoute(straight, point!);
  near(again!.distanceM, 0, 0.5);
  near((point!.lon - ORIGIN.lon) * M_LON, 1400);
  near((point!.lat - ORIGIN.lat) * M_LAT, 0);
});

test("on the route up to 100 m, a walk up to 2 km, then too far", () => {
  assert.equal(classifyPoint(0), "on_route");
  assert.equal(classifyPoint(99), "on_route");
  assert.equal(classifyPoint(100), "on_route");
  assert.equal(classifyPoint(101), "walk");
  assert.equal(classifyPoint(2000), "walk");
  assert.equal(classifyPoint(2001), "far");
  assert.equal(classifyPoint(snapToRoute(straight, at(1400, 97))[0]!.distanceM), "on_route");
  assert.equal(classifyPoint(snapToRoute(straight, at(1400, 103))[0]!.distanceM), "walk");
});

test("before the first stop and past the last stop", () => {
  const inner = line([[0, 0], [3000, 0]], [500, 1500, 2500])!;
  assert.equal(snapToRoute(inner, at(200, 0))[0]!.afterStop, 0);
  assert.equal(snapToRoute(inner, at(500, 0))[0]!.afterStop, 0);
  assert.equal(snapToRoute(inner, at(1600, 0))[0]!.afterStop, 1);
  assert.equal(snapToRoute(inner, at(2800, 0))[0]!.afterStop, 2);
  // Beyond the end of the road the end itself is the nearest place.
  const [end] = snapToRoute(inner, at(3400, 0));
  near(end!.alongM, 3000);
  near(end!.distanceM, 400);
});

test("a stop without a pin still gives a line, and is marked", () => {
  const some = line([[0, 0], [3000, 0]], [0, 1000, 2000, 3000], { pinned: [true, false, true, true] });
  assert.ok(some);
  assert.deepEqual(some.stops.map((s) => [s.id, s.pinned]), [["s1", true], ["s2", false], ["s3", true], ["s4", true]]);
  assert.equal(snapToRoute(some, at(1400, 10))[0]!.afterStop, 1);
});

test("no line: nothing sent, too short, or measures that do not fit the stops", () => {
  assert.equal(buildRouteLine(null, ["a"], false), null);
  assert.equal(line([[0, 0]], [0, 10], { lengthM: 10 }), null);
  assert.equal(line([[0, 0], [0, 0]], [0, 0]), null);
  const good = { polyline: encode([at(0, 0), at(1000, 0)]), lengthM: 1000, stopMeasuresM: [0, 1000], stopPinned: [true, true] };
  assert.ok(buildRouteLine(good, ["a", "b"], false));
  assert.equal(buildRouteLine({ ...good, polyline: "" }, ["a", "b"], false), null);
  assert.equal(buildRouteLine(good, ["a", "b", "c"], false), null);
  assert.equal(buildRouteLine(good, [], false), null);
  assert.equal(buildRouteLine({ ...good, stopPinned: [true] }, ["a", "b"], false), null);
  assert.equal(buildRouteLine({ ...good, stopMeasuresM: [1000, 0] }, ["a", "b"], false), null);
  assert.equal(buildRouteLine({ ...good, stopMeasuresM: [0, Number.NaN] }, ["a", "b"], false), null);
  assert.equal(buildRouteLine({ ...good, stopMeasuresM: [0, 1500] }, ["a", "b"], false), null);
});

test("distances along the line use the server's own length", () => {
  const scaled = line([[0, 0], [3000, 0]], [0, 1515, 3030], { lengthM: 3030 })!;
  near(snapToRoute(scaled, at(1500, 0))[0]!.alongM, 1515);
});

/** A 1 km square loop, stops at three corners and past the fourth. */
const square = (measures: number[]) =>
  line([[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]], measures, { closed: true })!;

test("a closed loop wraps from the last stop to the first", () => {
  const loop = square([500, 1500, 2500]);
  assert.equal(snapToRoute(loop, at(0, 500))[0]!.afterStop, 2);
  assert.equal(snapToRoute(loop, at(200, 0))[0]!.afterStop, 2);
  assert.equal(snapToRoute(loop, at(700, 0))[0]!.afterStop, 0);
  // The loop may be drawn from another place than its first stop.
  const turned = square([2500, 3500, 500]);
  assert.equal(snapToRoute(turned, at(500, 1000))[0]!.afterStop, 0);
  assert.equal(snapToRoute(turned, at(0, 100))[0]!.afterStop, 1);
  assert.equal(snapToRoute(turned, at(1000, 500))[0]!.afterStop, 2);
  // Measures that jump back twice are not one round.
  assert.equal(square([2500, 500, 2000, 100]), null);
});

test("the place where a loop closes is one place, not two", () => {
  const points = snapToRoute(square([500, 1500, 2500]), at(-20, -20));
  assert.equal(points.length, 1);
  assert.equal(pickRoutePoint(points).kind, "one");
});

/** 2 km out and back on the same road. */
const outAndBack = line([[0, 0], [2000, 0], [0, 0]], [0, 1000, 2000, 3000], { closed: true })!;

test("out and back on the same road asks which way", () => {
  const points = snapToRoute(outAndBack, at(500, 40));
  assert.deepEqual(points.map((p) => p.afterStop).sort(), [0, 3]);
  const pick = pickRoutePoint(points);
  assert.equal(pick.kind, "ask");
  assert.ok(pick.kind === "ask" && pick.points.length === 2);
});

test("at the turning point there is nothing to ask", () => {
  const points = snapToRoute(outAndBack, at(1990, 10));
  assert.equal(points.length, 1);
  assert.equal(points[0]!.afterStop, 1);
});

test("two roads at clearly different distances: the nearer one, no question", () => {
  const hook = line([[0, 0], [2000, 0], [2000, 300], [0, 300]], [0, 2000, 4300])!;
  const points = snapToRoute(hook, at(800, 60));
  assert.equal(points.length, 2);
  assert.ok(points[0]!.distanceM < points[1]!.distanceM);
  const pick = pickRoutePoint(points);
  assert.ok(pick.kind === "one" && pick.point === points[0]);
  // Halfway between the two roads it cannot know.
  assert.equal(pickRoutePoint(snapToRoute(hook, at(800, 150))).kind, "ask");
});

test("a winding road seen from far away is still one pass", () => {
  const winding: [number, number][] = [];
  for (let i = 0; i <= 30; i++) winding.push([i * 100, i % 2 === 0 ? 0 : 25]);
  const road = line(winding, [0, 3000])!;
  assert.equal(snapToRoute(road, at(1500, 900)).length, 1);
});

test("walking distance in words", () => {
  assert.equal(walkText(269), "350 m");
  assert.equal(walkText(10), "50 m");
  assert.equal(walkText(760), "1 km");
  assert.equal(walkText(950), "1.2 km");
  assert.equal(walkText(4000), "5.2 km");
});
