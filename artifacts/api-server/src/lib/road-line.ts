import type { FixedLoopRoadLine, FixedLoopStop } from "@workspace/db";
import { decodePolyline, encodePolyline } from "./road-match";
import { haversineMeters } from "./trail-distance";

/**
 * The e-jeep's road line (release 2): finding places on it, laying the stops
 * along it, and cutting the saved loop into the two directions. No database and
 * no network here; fixed-loop-line-db.ts does the saving.
 *
 * Where a stop lies along the line is worked out from the stop list each time,
 * so a new map pin needs no new line. A stop without a pin gets a place too: an
 * even guess between its neighbours.
 */

/** A point this close to the line is on the route. */
export const HOP_RADIUS_M = 100;
/** A pin farther than this from the line means that the line is not the stops' road. */
const MAX_PIN_OFF_M = 500;
/** A pin farther than this gets a "check the pin" note. */
const FAR_PIN_M = 100;
/** The saved loop's two ends may be this far apart. */
const LOOP_GAP_M = 500;
/** Two passes of the road this alike in distance from a point are both good. */
export const SAME_PASS_M = 20;
/** Neither direction of the e-jeep is shorter than this. */
const MIN_DIRECTION_M = 500;

export interface LinePoint {
  lat: number;
  lon: number;
}

/** A decoded line, with the metres from its start to each of its points. */
export interface RoadPath {
  points: LinePoint[];
  alongM: number[];
  lengthM: number;
}

/** A place on the line. */
export interface Spot extends LinePoint {
  /** Metres along the line. */
  measureM: number;
  /** Straight metres from the point that was asked about. */
  distanceM: number;
}

/** A line laid over a list of stops; the two lists match the stops. The apps get exactly this (`MapLine`). */
export interface StopLine {
  polyline: string;
  lengthM: number;
  stopMeasuresM: number[];
  stopPinned: boolean[];
}

export type BuiltLine = Pick<FixedLoopRoadLine, "polyline" | "lengthM">;
/** The length is measured from the points again, so it may be missing. */
type StoredLine = Pick<BuiltLine, "polyline"> & Partial<BuiltLine>;
/** A stop as far as the line cares: its map pin, if it has one. */
type StopPin = Pick<FixedLoopStop, "lat" | "lon">;

const round1 = (metres: number) => Math.round(metres * 10) / 10;
const pinOf = (stop: StopPin | undefined): LinePoint | null =>
  stop?.lat == null || stop.lon == null ? null : { lat: stop.lat, lon: stop.lon };

/** Every stop's pin in order; null when one is missing. */
export function allPins(stops: readonly FixedLoopStop[]): LinePoint[] | null {
  const pins = stops.flatMap((stop) => pinOf(stop) ?? []);
  return pins.length === stops.length ? pins : null;
}

// ── Lines and places on them ────────────────────────────────────────────────

/** Null when the points are all one place. */
export function roadPath(line: readonly LinePoint[]): RoadPath | null {
  const points: LinePoint[] = [];
  const alongM: number[] = [];
  for (const point of line) {
    const last = points.at(-1);
    const step = last ? haversineMeters(last, point) : 0;
    if (last && step === 0) continue;
    alongM.push(last ? alongM.at(-1)! + step : 0);
    points.push(point);
  }
  return points.length < 2 ? null : { points, alongM, lengthM: alongM.at(-1)! };
}

/** A stored line (precision 5); null when it is damaged. */
export function decodeLine(polyline: string): RoadPath | null {
  try {
    return roadPath(decodePolyline(polyline, 5).map(([lat, lon]) => ({ lat, lon })));
  } catch {
    return null;
  }
}

/** The points as a line to store. Its length is that of the encoded line, as every reader measures it. */
export function builtLine(points: readonly LinePoint[]): BuiltLine | null {
  const polyline = encodePolyline(points.map((p) => [p.lat, p.lon]), 5);
  const path = decodeLine(polyline);
  return path && { polyline, lengthM: round1(path.lengthM) };
}

const RAD = Math.PI / 180;
const METRES_PER_DEGREE = RAD * 6_371_000;

/**
 * The nearest place of every separate stretch of the road that is within
 * `radiusM` of the point, at or after `fromM`, in travel order.
 */
function stretchesNear(path: RoadPath, point: LinePoint, radiusM: number, fromM = 0): Spot[] {
  const metresPerLon = METRES_PER_DEGREE * Math.cos(point.lat * RAD);
  const found: Spot[] = [];
  /** The last stretch reached the end of its segment, so the next one may go on. */
  let open = false;
  for (let i = 0; i + 1 < path.points.length; i++) {
    const [startM, endM] = [path.alongM[i]!, path.alongM[i + 1]!];
    if (endM < fromM) continue;
    const [a, b] = [path.points[i]!, path.points[i + 1]!];
    // Flat metres with the point at 0,0; exact enough for anything near it.
    const [ax, ay] = [(a.lon - point.lon) * metresPerLon, (a.lat - point.lat) * METRES_PER_DEGREE];
    const [dx, dy] = [(b.lon - a.lon) * metresPerLon, (b.lat - a.lat) * METRES_PER_DEGREE];
    const squared = dx * dx + dy * dy;
    /** Where the perpendicular from the point meets this segment's line; 0 is `a`, 1 is `b`. */
    const foot = -(ax * dx + ay * dy) / squared;
    const reach = Math.sqrt((radiusM ** 2 - (ax + foot * dx) ** 2 - (ay + foot * dy) ** 2) / squared);
    const first = Math.max(0, foot - reach, Math.min(1, (fromM - startM) / (endM - startM)));
    const last = Math.min(1, foot + reach);
    // `reach` is NaN when even the perpendicular is too long.
    if (!(first <= last)) {
      open = false;
      continue;
    }
    const t = Math.min(last, Math.max(first, foot));
    const spot: Spot = {
      lat: a.lat + t * (b.lat - a.lat),
      lon: a.lon + t * (b.lon - a.lon),
      measureM: t === 1 ? endM : startM + t * (endM - startM),
      distanceM: Math.hypot(ax + t * dx, ay + t * dy),
    };
    if (!open || first > 0) found.push(spot);
    else if (spot.distanceM < found.at(-1)!.distanceM) found[found.length - 1] = spot;
    open = last === 1;
  }
  return found;
}

/** The closest place on the whole line. */
export function nearestOn(path: RoadPath, point: LinePoint): Spot {
  return stretchesNear(path, point, Infinity)[0]!;
}

/** One place for each separate time the road comes within `radiusM` of the point, nearest first. */
export function passesNear(path: RoadPath, point: LinePoint, radiusM = HOP_RADIUS_M): Spot[] {
  return stretchesNear(path, point, radiusM).sort((a, b) => a.distanceM - b.distanceM);
}

/**
 * The point's place on the road at or after `afterM`. On a road driven twice
 * that is the first pass ahead; a pass clearly farther away than the nearest
 * one is another road, not a pass.
 */
export function snapAhead(path: RoadPath, point: LinePoint, afterM: number): Spot | null {
  return stretchesNear(path, point, nearestOn(path, point).distanceM + SAME_PASS_M, afterM)[0] ?? null;
}

/**
 * Every time the road passes a point that is on the route, in travel order;
 * none when the point is not. A pass clearly farther away than the nearest one
 * is another road.
 */
export function passesOf(path: RoadPath, point: LinePoint): Spot[] {
  return stretchesNear(path, point, Math.min(HOP_RADIUS_M, nearestOn(path, point).distanceM + SAME_PASS_M));
}

/** Why a point on the map cannot be chosen; the e-jeep and the e-trike send it as their 409. */
export interface PointRefusal {
  code: string;
  message: string;
  extra?: Record<string, unknown>;
}

export const NO_ROAD_LINE: PointRefusal = { code: "NO_ROAD_LINE", message: "Pick-up along the road is not ready yet. Choose a stop." };

/** For a point that is not on the route: the nearest one that is. */
export function tooFarFromRoute(path: RoadPath, point: LinePoint): PointRefusal {
  const { lat, lon, distanceM } = nearestOn(path, point);
  return { code: "TOO_FAR_FROM_ROUTE", message: "We moved the dot onto the route. Check it.", extra: { nearest: { lat, lon, distanceM: round1(distanceM) } } };
}

/** The stretch of road at `measureM`: `i` runs from stop i to stop i + 1. */
export function segmentAt(stopMeasuresM: readonly number[], measureM: number): number {
  const after = stopMeasuresM.findIndex((stopM) => stopM > round1(measureM));
  return Math.max(0, (after < 0 ? stopMeasuresM.length - 1 : after) - 1);
}

// ── Stops along a line ──────────────────────────────────────────────────────

/** Metres along the line for each stop; null when the line is not their road. */
function layStops(path: RoadPath, stops: readonly StopPin[]): number[] | null {
  const known: (number | null)[] = [];
  let afterM = 0;
  for (const stop of stops) {
    const pin = pinOf(stop);
    if (!pin) {
      known.push(null);
      continue;
    }
    const spot = nearestOn(path, pin).distanceM <= MAX_PIN_OFF_M ? snapAhead(path, pin, afterM) : null;
    if (!spot) return null;
    known.push(spot.measureM);
    afterM = spot.measureM;
  }
  known[0] ??= 0;
  known[known.length - 1] ??= path.lengthM;
  const measuresM: number[] = [];
  known.forEach((measureM, i) => {
    if (measureM === null) return;
    const before = measuresM.length - 1;
    for (let j = before + 1; j < i; j++) {
      measuresM.push(measuresM[before]! + ((measureM - measuresM[before]!) * (j - before)) / (i - before));
    }
    measuresM.push(measureM);
  });
  return measuresM;
}

/** The line with these stops laid along it; null when it is not their road (a pin over 500 m away or out of order). */
export function lineForStops(line: StoredLine | null, stops: readonly StopPin[]): StopLine | null {
  const path = line && decodeLine(line.polyline);
  const measuresM = path && layStops(path, stops);
  if (!measuresM) return null;
  return {
    polyline: line.polyline,
    lengthM: round1(path.lengthM),
    stopMeasuresM: measuresM.map(round1),
    stopPinned: stops.map((stop) => pinOf(stop) !== null),
  };
}

/** Lines with their stops already laid: a list of trips asks for the same two again and again, and one takes some milliseconds. */
const laid = new Map<string, StopLine | null>();
const LAID_MAX = 50;

/** `lineForStops`, worked out once for each line and its stops. */
export function savedLineForStops(line: StoredLine, stops: readonly StopPin[]): StopLine | null {
  const key = JSON.stringify([line.polyline, stops.map(pinOf)]);
  let found = laid.get(key);
  if (found === undefined) {
    found = lineForStops(line, stops);
    if (laid.size >= LAID_MAX) laid.clear();
    laid.set(key, found);
  }
  return found;
}

/** The road a departure takes, with the departure's own stops; null until an admin has confirmed that direction. */
export function lineForRun(
  service: { outboundLine: FixedLoopRoadLine | null; returnLine: FixedLoopRoadLine | null },
  run: { direction: string; stops: FixedLoopStop[] },
): StopLine | null {
  const line = run.direction === "to_asc" ? service.outboundLine : service.returnLine;
  return line?.confirmedAt ? savedLineForStops(line, run.stops) : null;
}

// ── The saved loop ──────────────────────────────────────────────────────────

/** Whether a saved polyline is a loop that passes every stop that has a pin. */
export function fitsAsSavedLoop(polyline: string, stops: readonly FixedLoopStop[]): boolean {
  const path = decodeLine(polyline);
  if (!path || haversineMeters(path.points[0]!, path.points.at(-1)!) > LOOP_GAP_M) return false;
  return stops.every((stop) => {
    const pin = pinOf(stop);
    return !pin || nearestOn(path, pin).distanceM <= MAX_PIN_OFF_M;
  });
}

function placeAt(path: RoadPath, measureM: number): LinePoint {
  const after = path.alongM.findIndex((m) => m >= measureM);
  if (after <= 0) return after === 0 ? path.points[0]! : path.points.at(-1)!;
  const [a, b] = [path.points[after - 1]!, path.points[after]!];
  const [startM, endM] = [path.alongM[after - 1]!, path.alongM[after]!];
  const t = (measureM - startM) / (endM - startM);
  return { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
}

const cut = (path: RoadPath, fromM: number, toM: number): LinePoint[] => [
  placeAt(path, fromM),
  ...path.points.filter((_, i) => path.alongM[i]! > fromM && path.alongM[i]! < toM),
  placeAt(path, toM),
];

/** The road from one place on it to a later one; null when nothing lies between them. */
export function partOf(path: RoadPath, fromM: number, toM: number): RoadPath | null {
  return toM > fromM ? roadPath(cut(path, fromM, toM)) : null;
}

export interface SplitLoop {
  outbound: BuiltLine;
  return: BuiltLine;
}

/** The loop as driven in its saved order, cut at ASC; null when the stops do not come in order on their half. */
function splitOneWay(
  loop: RoadPath,
  outboundStops: readonly FixedLoopStop[],
  returnStops: readonly FixedLoopStop[],
  asc: LinePoint,
): SplitLoop | null {
  const start = pinOf(outboundStops[0]);
  const startM = start ? nearestOn(loop, start).measureM : 0;
  // From the first stop's pin round to it again; without a pin, the loop as it was saved.
  const path = start ? roadPath([...cut(loop, startM, loop.lengthM), ...cut(loop, 0, startM)])! : loop;
  for (const { measureM } of passesNear(path, asc, nearestOn(path, asc).distanceM + SAME_PASS_M)) {
    if (Math.min(measureM, path.lengthM - measureM) < MIN_DIRECTION_M) continue;
    const outbound = builtLine(cut(path, 0, measureM))!;
    const back = builtLine(cut(path, measureM, path.lengthM))!;
    if (lineForStops(outbound, outboundStops) && lineForStops(back, returnStops)) return { outbound, return: back };
  }
  return null;
}

/**
 * Cuts the saved loop at ASC, where the way out ends and the way back begins.
 * A loop is saved in the order it is driven, so it is turned round only when
 * the stops do not come in order as it was saved; how near the pins are to each
 * road says nothing about the direction. Null = the loop does not match the
 * stops. The same loop and stops always give the same two lines.
 */
export function splitSavedLoop(
  polyline: string,
  outboundStops: readonly FixedLoopStop[],
  returnStops: readonly FixedLoopStop[],
): SplitLoop | null {
  const loop = decodeLine(polyline);
  const asc = pinOf(returnStops[0]);
  if (!loop || !asc || outboundStops.at(-1)?.key !== returnStops[0]?.key) return null;
  return splitOneWay(loop, outboundStops, returnStops, asc)
    ?? splitOneWay(roadPath([...loop.points].reverse())!, outboundStops, returnStops, asc);
}

// ── What the admin sees ─────────────────────────────────────────────────────

export interface RoadLineView {
  /** Passengers can use only a `confirmed` line. */
  status: "none" | "needs_check" | "confirmed" | "does_not_fit";
  polyline: string | null;
  lengthM: number | null;
  source: FixedLoopRoadLine["source"] | null;
  builtAt: string | null;
  confirmedAt: string | null;
  /** Names of the stops without a map pin. */
  missingStops: string[];
  /** Pins more than 100 m from the road. */
  farStops: { name: string; distanceM: number }[];
  /** Every stop has a pin, so the line can be made from the stops. */
  stopsReady: boolean;
}

export function roadLineView(line: FixedLoopRoadLine | null, stops: readonly FixedLoopStop[]): RoadLineView {
  const missingStops = stops.filter((stop) => !pinOf(stop)).map((stop) => stop.name);
  const path = line && decodeLine(line.polyline);
  const farStops = stops.flatMap((stop) => {
    const pin = pinOf(stop);
    const distanceM = path && pin ? Math.round(nearestOn(path, pin).distanceM) : 0;
    return distanceM > FAR_PIN_M ? [{ name: stop.name, distanceM }] : [];
  });
  const fits = lineForStops(line, stops) !== null;
  return {
    status: !line ? "none" : !fits ? "does_not_fit" : line.confirmedAt ? "confirmed" : "needs_check",
    polyline: line?.polyline ?? null,
    lengthM: line?.lengthM ?? null,
    source: line?.source ?? null,
    builtAt: line?.builtAt ?? null,
    confirmedAt: line?.confirmedAt ?? null,
    missingStops,
    farStops,
    stopsReady: missingStops.length === 0,
  };
}
