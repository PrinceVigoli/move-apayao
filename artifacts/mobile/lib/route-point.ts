/**
 * Where a person stands along a vehicle's road line, for "Pick me up here".
 * Pure, so it is unit tested with node:test.
 *
 * The app sends the point ON THE LINE, never the raw phone position: the
 * server refuses anything over 100 m away, and somebody 350 m from the road
 * chose the green dot, not the place where they stand. The server checks
 * everything again and its answer wins.
 */
import { decodeRoutePolyline, type MapLine } from "@workspace/api-client-react";

export type LatLon = { lat: number; lon: number };

/** The `lat` and `lon` of a screen's address, when both are numbers. */
export function pointFromParams(params: Record<string, string | string[] | undefined>): LatLon | null {
  const [lat, lon] = [params.lat, params.lon].map((text) =>
    typeof text === "string" && text.trim() !== "" ? Number(text) : NaN,
  ) as [number, number];
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

export type RouteLineStop = {
  id: string;
  alongM: number;
  /** False: no map pin yet, so its place on the line is a guess. Never name
      or number such a stop to the passenger. */
  pinned: boolean;
};

export type RouteLine = { coords: LatLon[]; closed: boolean; stops: RouteLineStop[]; lengthM: number };

export type RoutePoint = LatLon & {
  /** Straight metres from the person to this point. */
  distanceM: number;
  alongM: number;
  /**
   * Position in `stops` of the last stop before this point: the point lies
   * between `afterStop` and `afterStop + 1` (on a closed line, the first stop
   * follows the last one). On an open line a point before the first stop
   * counts as 0, and one past the last stop gives the last stop.
   */
  afterStop: number;
};

const EARTH_RADIUS_M = 6_371_000;
const RAD = Math.PI / 180;
/** Closer than this along the line it is the same pass of the road. */
const PASS_GAP_M = 200;
/** Two passes this alike in distance: only the person knows which one. */
export const ASK_WITHIN_M = 30;
/** Two places this close are the same spot on a road driven twice. */
const SAME_SPOT_M = 50;

export const ON_ROUTE_M = 100;
export const WALK_LIMIT_M = 2_000;
/** Getting off is at least this far after getting on; the server refuses less. */
export const MIN_RIDE_M = 50;

type XY = { x: number; y: number };

/** Metres east and north of `origin`; exact enough within a municipality. */
function flat(origin: LatLon, p: LatLon): XY {
  return {
    x: (p.lon - origin.lon) * RAD * EARTH_RADIUS_M * Math.cos(origin.lat * RAD),
    y: (p.lat - origin.lat) * RAD * EARTH_RADIUS_M,
  };
}

function metres(a: LatLon, b: LatLon): number {
  const d = flat(a, b);
  return Math.hypot(d.x, d.y);
}

/** Metres along the drawn line at each of its points. */
function measure(coords: readonly LatLon[]): number[] {
  const along = [0];
  for (let i = 1; i < coords.length; i++) along.push(along[i - 1]! + metres(coords[i - 1]!, coords[i]!));
  return along;
}

/**
 * The line with its stops, or null for "no line": nothing was sent, it is
 * too short, or its measures do not belong to these stops. A stop without a
 * pin is fine; the server has then estimated its place.
 */
export function buildRouteLine(
  line: MapLine | null,
  stopIds: readonly string[],
  closed: boolean,
): RouteLine | null {
  if (!line || stopIds.length === 0) return null;
  const { stopMeasuresM: measures, stopPinned: pinned, lengthM } = line;
  if (measures.length !== stopIds.length || pinned.length !== stopIds.length) return null;
  const coords = decodeRoutePolyline(line.polyline).map((p) => ({ lat: p.latitude, lon: p.longitude }));
  if (coords.length < 2 || !(lengthM > 0) || !(measure(coords).at(-1)! > 0)) return null;
  // A metre of slack: the server rounds.
  if (!measures.every((m) => m >= -1 && m <= lengthM + 1)) return null;
  // Stops come in driving order. A loop may be drawn from another place than
  // its first stop, so there the measures may start again once.
  const steps = closed ? measures.length : measures.length - 1;
  let backwards = 0;
  for (let i = 0; i < steps; i++) {
    if (measures[(i + 1) % measures.length]! < measures[i]!) backwards++;
  }
  if (backwards > (closed ? 1 : 0)) return null;
  return {
    coords,
    closed,
    lengthM,
    stops: stopIds.map((id, i) => ({ id, alongM: measures[i]!, pinned: pinned[i]! })),
  };
}

function stopBefore(line: RouteLine, alongM: number): number {
  let best = -1;
  let last = 0;
  line.stops.forEach((stop, i) => {
    if (stop.alongM <= alongM && (best < 0 || stop.alongM >= line.stops[best]!.alongM)) best = i;
    if (stop.alongM >= line.stops[last]!.alongM) last = i;
  });
  if (best >= 0) return best;
  return line.closed ? last : 0;
}

/** The place at `alongM` metres along the line, seen from `from`. */
export function pointAlong(line: RouteLine, alongM: number, from?: LatLon): RoutePoint {
  const own = measure(line.coords);
  const ownM = (Math.min(line.lengthM, Math.max(0, alongM)) / line.lengthM) * own.at(-1)!;
  const i = Math.max(1, own.findIndex((m) => m >= ownM));
  const [a, b] = [line.coords[i - 1]!, line.coords[i]!];
  const length = own[i]! - own[i - 1]!;
  const t = length === 0 ? 0 : (ownM - own[i - 1]!) / length;
  const place = { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
  return { ...place, distanceM: from ? metres(from, place) : 0, alongM, afterStop: stopBefore(line, alongM) };
}

type Candidate = LatLon & { distanceM: number; ownM: number; segment: number };

/**
 * The nearest point of the line for each separate time the vehicle passes
 * the person, nearest first. Usually one; two when the vehicle comes back.
 */
export function snapToRoute(line: RouteLine, p: LatLon): RoutePoint[] {
  const { coords } = line;
  const own = measure(coords);
  const total = own.at(-1)!;
  const xy = coords.map((c) => flat(p, c));
  const away = xy.map((v) => Math.hypot(v.x, v.y));

  const nearest: Candidate[] = [];
  for (let i = 0; i + 1 < coords.length; i++) {
    const [a, b] = [xy[i]!, xy[i + 1]!];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const squared = dx * dx + dy * dy;
    const t = squared === 0 ? 0 : Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / squared));
    nearest.push({
      lat: coords[i]!.lat + t * (coords[i + 1]!.lat - coords[i]!.lat),
      lon: coords[i]!.lon + t * (coords[i + 1]!.lon - coords[i]!.lon),
      distanceM: Math.hypot(a.x + t * dx, a.y + t * dy),
      ownM: own[i]! + t * (own[i + 1]! - own[i]!),
      segment: i,
    });
  }

  /** How far the line gets from the person between two of its places. */
  const farthest = (fromSegment: number, toSegment: number): number => {
    let max = 0;
    for (let i = fromSegment + 1; i <= toSegment; i++) max = Math.max(max, away[i]!);
    return max;
  };
  const separate = (a: Candidate, b: Candidate): boolean => {
    const [first, second] = a.ownM <= b.ownM ? [a, b] : [b, a];
    const gap = second.ownM - first.ownM;
    if (Math.min(gap, line.closed ? total - gap : gap) <= PASS_GAP_M) return false;
    if (metres(a, b) <= SAME_SPOT_M) return true;
    // Otherwise the vehicle must really leave and come back: a winding road
    // seen from far away has many "nearest" places but is one pass.
    const mustReach = Math.max(a.distanceM, b.distanceM) + ASK_WITHIN_M;
    if (farthest(first.segment, second.segment) < mustReach) return false;
    if (!line.closed) return true;
    const around = Math.max(
      farthest(second.segment, coords.length - 1),
      farthest(-1, first.segment),
    );
    return around >= mustReach;
  };

  const passes: Candidate[] = [];
  const locallyNearest = nearest.filter(
    (c, i) =>
      c.distanceM <= (nearest[i - 1]?.distanceM ?? Infinity) &&
      c.distanceM <= (nearest[i + 1]?.distanceM ?? Infinity),
  );
  for (const c of locallyNearest.sort((a, b) => a.distanceM - b.distanceM)) {
    if (passes.every((pass) => separate(pass, c))) passes.push(c);
  }
  return passes.map((c) => {
    // The server's length wins over ours, so its stop measures stay true.
    const alongM = (c.ownM / total) * line.lengthM;
    return { lat: c.lat, lon: c.lon, distanceM: c.distanceM, alongM, afterStop: stopBefore(line, alongM) };
  });
}

/**
 * One point, or the question "Which way are you going?" when the vehicle
 * passes about as close on the way back. For e-trikes only: an e-jeep
 * direction is already chosen, so there the first (nearest) point counts.
 * `points` comes from snapToRoute and must not be empty.
 */
export function pickRoutePoint(
  points: RoutePoint[],
): { kind: "one"; point: RoutePoint } | { kind: "ask"; points: RoutePoint[] } {
  const point = points[0]!;
  const alike = points.filter((p) => p.distanceM - point.distanceM <= ASK_WITHIN_M);
  return alike.length > 1 ? { kind: "ask", points: alike } : { kind: "one", point };
}

export function classifyPoint(distanceM: number): "on_route" | "walk" | "far" {
  if (distanceM <= ON_ROUTE_M) return "on_route";
  return distanceM <= WALK_LIMIT_M ? "walk" : "far";
}

/** Straight metres as a walk: about 1.3 times longer, to the nearest 50 m. */
export function walkText(distanceM: number): string {
  const walkM = Math.max(50, Math.round((distanceM * 1.3) / 50) * 50);
  if (walkM < 1000) return `${walkM} m`;
  return `${((distanceM * 1.3) / 1000).toFixed(1).replace(/\.0$/, "")} km`;
}
