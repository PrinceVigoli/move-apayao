import assert from "node:assert/strict";
import test from "node:test";
import type { FixedLoopRoadLine, FixedLoopStop } from "@workspace/db";
import { ALL_STOPS, placesFrom, polylineOf, savedLoop, type Place } from "./fixtures/saved-loop";
import {
  builtLine, decodeLine, fitsAsSavedLoop, lineForRun, lineForStops, nearestOn, passesNear, roadLineView, roadPath,
  snapAhead, splitSavedLoop,
} from "./road-line";
import { haversineMeters } from "./trail-distance";

const ORIGIN = { lat: 18.25, lon: 121.36 };
const at = placesFrom(ORIGIN);
const loop = savedLoop(ORIGIN);
const near = (actual: number, expected: number, slack: number, what = "value") =>
  assert.ok(Math.abs(actual - expected) <= slack, `${what}: ${actual} is not within ${slack} of ${expected}`);
const path = (...places: Place[]) => roadPath(places)!;
const pathOf = (polyline: string) => decodeLine(polyline)!;
const ends = (polyline: string) => {
  const { points } = pathOf(polyline);
  return [points[0]!, points.at(-1)!] as const;
};
const isAt = (actual: Place, expected: Place, slackM = 2) => near(haversineMeters(actual, expected), 0, slackM, "distance to the expected place");
const stored = (polyline: string, confirmedAt: string | null = null): FixedLoopRoadLine =>
  ({ polyline, lengthM: 1, source: "saved_loop", sourceRouteId: 7, builtAt: "2026-12-24T00:00:00.000Z", confirmedAt });

const northM = Math.hypot(1000, 3000) + Math.hypot(4000, 1000) + Math.hypot(3000, 1000);
const southM = 2000 + Math.hypot(4000, 1500) + Math.hypot(4000, 500);

// ── Points on a line ────────────────────────────────────────────────────────

test("nearestOn: the closest place between two vertices, with its distance and metres along", () => {
  const spot = nearestOn(path(at(0, 0), at(3000, 0), at(3000, 1000)), at(1200, 90));
  near(spot.distanceM, 90, 0.1);
  near(spot.measureM, 1200, 0.5);
  isAt(spot, at(1200, 0), 0.5);
});

test("passesNear: 99 m from the road counts, 101 m does not", () => {
  const road = path(at(0, 0), at(3000, 0));
  assert.equal(passesNear(road, at(1500, 99)).length, 1);
  assert.equal(passesNear(road, at(1500, 101)).length, 0);
  assert.equal(passesNear(road, at(-99, 0)).length, 1, "before the start");
  assert.equal(passesNear(road, at(3101, 0)).length, 0, "past the end");
});

test("passesNear: one place for each time the road comes by, the nearest first", () => {
  // Out along y = 0, back along y = 60.
  const road = path(at(0, 0), at(3000, 0), at(3000, 60), at(0, 60));
  const passes = passesNear(road, at(1000, 50));
  assert.equal(passes.length, 2);
  near(passes[0]!.distanceM, 10, 0.1);
  near(passes[0]!.measureM, 3000 + 60 + 2000, 1);
  near(passes[1]!.measureM, 1000, 1);
  // Many vertices close together are still one pass.
  const winding = path(...Array.from({ length: 40 }, (_, i) => at(i * 10, i % 2 ? 4 : 0)));
  assert.equal(passesNear(winding, at(200, 30)).length, 1);
});

test("snapAhead: takes the pass ahead on a road driven twice, and none when it is all behind", () => {
  const road = path(at(0, 0), at(3000, 0), at(0, 0));
  const pin = at(1000, 5);
  near(snapAhead(road, pin, 0)!.measureM, 1000, 1);
  near(snapAhead(road, pin, 1500)!.measureM, 5000, 1);
  assert.equal(snapAhead(road, pin, 5100), null);
});

test("snapAhead: another road that is much farther away is not a pass", () => {
  // The road comes back 300 m to the north: the stop is on the first part.
  const road = path(at(0, 0), at(3000, 0), at(3000, 300), at(0, 300));
  assert.equal(snapAhead(road, at(1000, 0), 1500), null);
});

test("snapAhead: a place at the very end of the line is still found from the end", () => {
  const road = path(at(0, 0), at(1234, 567), at(3000, 0));
  const end = nearestOn(road, at(3100, 0));
  assert.equal(end.measureM, road.lengthM);
  assert.equal(snapAhead(road, at(3100, 5), end.measureM)?.measureM, road.lengthM);
});

test("a line of one place, or a damaged one, is no line", () => {
  assert.equal(roadPath([at(0, 0), at(0, 0)]), null);
  assert.equal(roadPath([]), null);
  assert.equal(decodeLine(polylineOf([at(0, 0)])), null);
  assert.equal(decodeLine("_p~iF~ps|"), null);
  assert.equal(builtLine([at(0, 0)]), null);
});

// ── Stops along a line ──────────────────────────────────────────────────────

const stop = (key: string, pin?: Place): FixedLoopStop => ({ key, name: key.toUpperCase(), ...pin });

test("lineForStops: pins are projected, stops without a pin share the road between them evenly", () => {
  const polyline = polylineOf([at(0, 0), at(8000, 0)]);
  const fitted = lineForStops(stored(polyline), [
    stop("a"), stop("b"), stop("c", at(4000, 30)), stop("d"), stop("e"), stop("f", at(7000, -20)), stop("g"),
  ])!;
  assert.deepEqual(fitted.stopPinned, [false, false, true, false, false, true, false]);
  [0, 2000, 4000, 5000, 6000, 7000, 8000].forEach((m, i) => near(fitted.stopMeasuresM[i]!, m, 2, `stop ${i}`));
  assert.equal(fitted.stopMeasuresM.at(-1), fitted.lengthM, "an unpinned last stop is the end of the line");
  assert.equal(fitted.polyline, polyline);
  assert.deepEqual(Object.keys(fitted).sort(), ["lengthM", "polyline", "stopMeasuresM", "stopPinned"], "exactly what the apps get");
});

test("lineForStops: no pin at all still gives a line", () => {
  const fitted = lineForStops(stored(polylineOf([at(0, 0), at(3000, 0)])), [stop("a"), stop("b"), stop("c"), stop("d")])!;
  [0, 1000, 2000, 3000].forEach((m, i) => near(fitted.stopMeasuresM[i]!, m, 2));
});

test("lineForStops: null for a pin over 500 m away, pins out of order, or no line", () => {
  const line = stored(polylineOf([at(0, 0), at(8000, 0)]));
  assert.ok(lineForStops(line, [stop("a"), stop("b", at(3000, 498)), stop("c")]));
  assert.equal(lineForStops(line, [stop("a"), stop("b", at(3000, 502)), stop("c")]), null);
  assert.equal(lineForStops(line, [stop("a"), stop("b", at(5000, 0)), stop("c", at(3000, 0)), stop("d")]), null);
  assert.equal(lineForStops(null, [stop("a"), stop("b")]), null);
  assert.equal(lineForStops(stored("_p~iF~ps|"), [stop("a"), stop("b")]), null);
});

test("lineForStops: two pins facing each other across the road are not out of order", () => {
  const line = stored(polylineOf([at(0, 0), at(8000, 0)]));
  const fitted = lineForStops(line, [stop("a"), stop("b", at(3010, 15)), stop("c", at(3000, -15)), stop("d")])!;
  assert.ok(fitted, "10 m the wrong way round is how pins are placed, not a wrong road");
  assert.ok(fitted.stopMeasuresM[2]! >= fitted.stopMeasuresM[1]!);
});

test("lineForRun: only a confirmed line, of the run's direction, with the run's own stops", () => {
  const out = polylineOf([at(0, 0), at(8000, 0)]);
  const back = polylineOf([at(8000, 0), at(0, 0)]);
  const stops = [stop("a"), stop("b", at(2000, 0)), stop("c")];
  const confirmed = "2026-12-24T01:00:00.000Z";
  const service = { outboundLine: stored(out, confirmed), returnLine: stored(back) };
  assert.equal(lineForRun(service, { direction: "to_asc", stops })?.polyline, out);
  near(lineForRun(service, { direction: "to_asc", stops })!.stopMeasuresM[1]!, 2000, 2);
  assert.equal(lineForRun(service, { direction: "to_pudtol", stops }), null, "not confirmed");
  const both = { ...service, returnLine: stored(back, confirmed) };
  assert.equal(lineForRun(both, { direction: "to_pudtol", stops })?.polyline, back);
  near(lineForRun(both, { direction: "to_pudtol", stops })!.stopMeasuresM[1]!, 6000, 2);
  // A departure that kept stops this road does not pass has no line.
  assert.equal(lineForRun(service, { direction: "to_asc", stops: [stop("x", at(2000, 900)), stop("y")] }), null);
  assert.equal(lineForRun({ outboundLine: null, returnLine: null }, { direction: "to_asc", stops }), null);
});

// ── Finding and splitting the saved loop ────────────────────────────────────

test("fitsAsSavedLoop: ends together and near every pinned stop", () => {
  const { outboundStops, returnStops } = loop.stops();
  const all = [...outboundStops, ...returnStops];
  assert.equal(fitsAsSavedLoop(loop.polyline, all), true);
  assert.equal(fitsAsSavedLoop(polylineOf(loop.road.slice(0, 5)), all), false, "one way only: its ends are far apart");
  assert.equal(fitsAsSavedLoop(polylineOf([...loop.road.slice(0, -1), at(0, 490)]), all), true, "ends 490 m apart");
  assert.equal(fitsAsSavedLoop(polylineOf([...loop.road.slice(0, -1), at(0, 510)]), all), false, "ends 510 m apart");
  assert.equal(fitsAsSavedLoop(loop.polyline, [...all, stop("far", at(-600, 0))]), false, "a pinned stop it does not pass");
  assert.equal(fitsAsSavedLoop("_p~iF~ps|", all), false, "damaged");
});

test("splitSavedLoop: 4 stops without a pin still give both directions, split at ASC", () => {
  const { outboundStops, returnStops } = loop.stops();
  const halves = splitSavedLoop(loop.polyline, outboundStops, returnStops)!;
  const [outStart, outEnd] = ends(halves.outbound.polyline);
  const [backStart, backEnd] = ends(halves.return.polyline);
  isAt(outStart, at(0, 0));
  isAt(outEnd, at(8000, 5000));
  isAt(backStart, at(8000, 5000));
  isAt(backEnd, at(0, 0));
  near(halves.outbound.lengthM, 2000 + northM, 5);
  near(halves.return.lengthM, southM + 2000, 5);
  const out = lineForStops(stored(halves.outbound.polyline), outboundStops)!;
  assert.deepEqual(out.stopPinned, [false, false, false, true, true]);
  near(out.stopMeasuresM[4]!, out.lengthM, 12, "ASC is the end of the way out");
  near(out.stopMeasuresM[2]! - out.stopMeasuresM[1]!, out.stopMeasuresM[1]!, 0.2, "an even guess before the Capitol");
  const back = lineForStops(stored(halves.return.polyline), returnStops)!;
  assert.deepEqual(back.stopPinned, [true, false, false, false]);
  assert.equal(back.stopMeasuresM[3], back.lengthM);
});

test("splitSavedLoop: all stops pinned, with a road driven both ways and Dagupan Gym in both directions", () => {
  const { outboundStops, returnStops } = loop.stops(ALL_STOPS);
  const halves = splitSavedLoop(loop.polyline, outboundStops, returnStops)!;
  const out = lineForStops(stored(halves.outbound.polyline), outboundStops)!;
  const back = lineForStops(stored(halves.return.polyline), returnStops)!;
  near(out.stopMeasuresM[1]!, 1000, 5, "Dagupan Gym on the way out");
  near(back.stopMeasuresM[2]!, back.lengthM - 1000, 5, "Dagupan Gym on the way back");
  near(back.stopMeasuresM[1]!, 2000, 5, "Tumog");
  // The same answer every time.
  assert.deepEqual(splitSavedLoop(loop.polyline, outboundStops, returnStops), halves);
});

test("splitSavedLoop: a loop saved the other way round is turned", () => {
  const { outboundStops, returnStops } = loop.stops();
  const halves = splitSavedLoop(polylineOf([...loop.road].reverse()), outboundStops, returnStops)!;
  near(halves.outbound.lengthM, 2000 + northM, 5, "out by the north, past the Capitol");
  near(halves.return.lengthM, southM + 2000, 5);
  isAt(ends(halves.outbound.polyline)[0], at(0, 0));
});

test("splitSavedLoop: the saved order stands when the stops come in order that way, also when a pin is nearer to the way back", () => {
  // The Capitol lies between its two roads: 114 m from the way out, 20 m from the way back.
  const road = [...loop.road.slice(0, 5), at(7400, 5060), at(8000, 3000), ...loop.road.slice(6)];
  const { outboundStops, returnStops } = loop.stops();
  const stops = outboundStops.map((s) => (s.key === "capitol" ? { ...s, ...at(7400, 5080) } : s));
  const halves = splitSavedLoop(polylineOf(road), stops, returnStops)!;
  near(halves.outbound.lengthM, 2000 + northM, 5, "out by Payanan Road");
  isAt(ends(halves.return.polyline)[1], at(0, 0));
});

test("splitSavedLoop: a loop that starts elsewhere is started at the first stop's pin", () => {
  // Saved from Tumog round to Tumog.
  const fromTumog = [...loop.road.slice(5, 8), ...loop.road.slice(0, 6)];
  const { outboundStops, returnStops } = loop.stops(["pudtol_market", "capitol", "asc"]);
  const halves = splitSavedLoop(polylineOf(fromTumog), outboundStops, returnStops)!;
  isAt(ends(halves.outbound.polyline)[0], at(0, 0));
  near(halves.outbound.lengthM, 2000 + northM, 5);
  near(halves.return.lengthM, southM + 2000, 5);
});

test("splitSavedLoop: null when ASC has no pin or is not where the directions meet, or the stops are in another order", () => {
  const { outboundStops, returnStops } = loop.stops();
  const split = (out: FixedLoopStop[], back: FixedLoopStop[]) => splitSavedLoop(loop.polyline, out, back);
  assert.equal(split(...(Object.values(loop.stops(["capitol"])) as [FixedLoopStop[], FixedLoopStop[]])), null, "no ASC pin");
  assert.equal(split(outboundStops.slice(0, -1), returnStops), null, "the way out ends at another stop");
  const { capitol, luna_nhs } = loop.pins;
  const swapped = [stop("market"), stop("capitol", capitol), stop("luna_nhs", luna_nhs), outboundStops.at(-1)!];
  assert.equal(split(swapped, returnStops), null, "wrong order both ways round");
  assert.equal(splitSavedLoop("_p~iF~ps|", outboundStops, returnStops), null);
});

test("splitSavedLoop: null when the loop starts at ASC and the market has no pin to start from", () => {
  const fromAsc = [...loop.road.slice(4, 8), ...loop.road.slice(0, 5)];
  const { outboundStops, returnStops } = loop.stops();
  assert.equal(splitSavedLoop(polylineOf(fromAsc), outboundStops, returnStops), null, "nothing says where the way out begins");
  const pinned = loop.stops(["pudtol_market", "capitol", "asc"]);
  assert.ok(splitSavedLoop(polylineOf(fromAsc), pinned.outboundStops, pinned.returnStops));
});

// ── What the admin sees ─────────────────────────────────────────────────────

test("roadLineView: none, needs_check, confirmed and does_not_fit, with the stops to look at", () => {
  const polyline = polylineOf([at(0, 0), at(8000, 0)]);
  const stops = [stop("a"), stop("b", at(2000, 99)), stop("c", at(4000, 160)), stop("d", at(8000, 0))];
  assert.deepEqual(roadLineView(null, stops), {
    status: "none", polyline: null, lengthM: null, source: null, builtAt: null, confirmedAt: null,
    missingStops: ["A"], farStops: [], stopsReady: false,
  });
  const line = stored(polyline);
  assert.deepEqual(roadLineView(line, stops), {
    status: "needs_check", polyline, lengthM: line.lengthM, source: "saved_loop", builtAt: line.builtAt, confirmedAt: null,
    missingStops: ["A"], farStops: [{ name: "C", distanceM: 160 }], stopsReady: false,
  });
  const confirmed = stored(polyline, "2026-12-24T01:00:00.000Z");
  assert.equal(roadLineView(confirmed, stops).status, "confirmed");
  assert.equal(roadLineView(confirmed, stops).confirmedAt, "2026-12-24T01:00:00.000Z");
  // A pin moved far away: the line is off, and the card can say which pin.
  const moved = roadLineView(confirmed, [stop("a", at(0, 0)), stop("b", at(2000, 700)), stop("d", at(8000, 0))]);
  assert.deepEqual([moved.status, moved.farStops, moved.stopsReady], ["does_not_fit", [{ name: "B", distanceM: 700 }], true]);
});
