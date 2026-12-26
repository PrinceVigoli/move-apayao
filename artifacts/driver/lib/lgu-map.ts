/**
 * The LGU driver's map: the road line, the dashes used when there is no road,
 * and distances along it. Pure, so it runs under node:test;
 * components/LguRouteMap.tsx draws it.
 */
import { decodeRoutePolyline } from "@workspace/api-client-react";
import type { MapPoint } from "./map-region";
import { distanceM } from "./navigation";

export type LguMapKind = "ejeep" | "etrike";

export interface LguMapStop {
  key: string;
  /** 1-based place on the route, drawn on the pin. */
  ordinal: number;
  coordinate: MapPoint;
  title: string;
  state: "passed" | "next" | "later" | "lastReached";
  /** People at this stop: waiting (e-trike) or booked (e-jeep). null: not known. */
  badge: number | null;
}

/** "road": where the vehicle drives. "joined": stops joined straight, only a direction. */
export interface LguMapLine {
  points: MapPoint[];
  style: "road" | "joined";
}

/** The road lines come from OpenStreetMap, which must be named wherever they show. */
export const MAP_ATTRIBUTION = "© OpenStreetMap contributors";

export interface MaybePinned {
  lat?: number | null;
  lon?: number | null;
}

/** null for a stop without a usable pin. */
export function stopPoint({ lat, lon }: MaybePinned): MapPoint | null {
  if (lat == null || lon == null) return null;
  // Also false for NaN.
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { latitude: lat, longitude: lon } : null;
}

/**
 * Neighbouring stops joined straight. A stop without a pin breaks the line:
 * joining the stops on either side of it would show a way nobody checked.
 * `loop`: the last stop is followed by the first.
 */
export function joinedSegments(stops: readonly MaybePinned[], { loop = false } = {}): MapPoint[][] {
  const inOrder = loop && stops.length > 2 ? [...stops, stops[0]] : stops;
  const runs: MapPoint[][] = [[]];
  for (const stop of inOrder) {
    const point = stopPoint(stop);
    if (point) runs[runs.length - 1].push(point);
    else runs.push([]);
  }
  return runs.filter((run) => run.length > 1);
}

/** The road, whole, whatever pins are missing; without a road, the dashes. */
export function runLine(input: {
  polyline: string | null;
  stops: readonly MaybePinned[];
  loop?: boolean;
}): LguMapLine[] {
  const road = input.polyline ? decodeRoutePolyline(input.polyline) : [];
  const usable = road.length > 1 && road.every((p) => stopPoint({ lat: p.latitude, lon: p.longitude }));
  if (usable) return [{ points: road, style: "road" }];
  return joinedSegments(input.stops, { loop: input.loop }).map((points) => ({ points, style: "joined" }));
}

export interface OnLine {
  /** From the start of the line to the nearest place on it. */
  alongM: number;
  /** From that place to the point. */
  offM: number;
}

const M_PER_DEGREE = (6_371_000 * Math.PI) / 180;

/** How the line goes by `p`: the nearest place on each piece, and each piece's end. */
function walk(line: readonly MapPoint[], p: MapPoint): OnLine[] {
  const perLon = M_PER_DEGREE * Math.cos((p.latitude * Math.PI) / 180);
  // Metres east and north of `p`: flat is close enough over a town.
  const flat = line.map((q) => ({
    x: (q.longitude - p.longitude) * perLon,
    y: (q.latitude - p.latitude) * M_PER_DEGREE,
  }));
  let start = 0;
  return flat.slice(1).flatMap((b, i) => {
    const a = flat[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    const share = length === 0 ? 0 : Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / length ** 2));
    const place = { alongM: start + share * length, offM: Math.hypot(a.x + share * dx, a.y + share * dy) };
    start += length;
    return [place, { alongM: start, offM: Math.hypot(b.x, b.y) }];
  });
}

const lengthOf = (line: readonly MapPoint[]): number => walk(line, line[0]).at(-1)?.alongM ?? 0;

const nearest = (places: readonly OnLine[]): OnLine => places.reduce((a, b) => (b.offM < a.offM ? b : a));

/** null: there is no line. */
export function alongLine(line: readonly MapPoint[], p: MapPoint): OnLine | null {
  return line.length > 1 ? nearest(walk(line, p)) : null;
}

/** A road driven out and back lies this close to itself. */
const SAME_ROAD_M = 25;

/**
 * Every time the line goes by `p`: twice on a road driven out and back. The
 * line has gone by once it is `SAME_ROAD_M` further away again.
 */
function passes(line: readonly MapPoint[], p: MapPoint): OnLine[] {
  const places = walk(line, p);
  const found: OnLine[] = [];
  let best = places[0];
  let furthest: number | null = null; // set while the line leads away from `p`
  for (const place of places) {
    if (furthest === null) {
      if (place.offM < best.offM) best = place;
      else if (place.offM > best.offM + SAME_ROAD_M) {
        found.push(best);
        furthest = place.offM;
      }
    } else if (place.offM > furthest) {
      furthest = place.offM;
    } else if (place.offM < furthest - SAME_ROAD_M) {
      best = place;
      furthest = null;
    }
  }
  if (furthest === null) found.push(best);
  const limit = nearest(found).offM + SAME_ROAD_M;
  return found.filter((place) => place.offM <= limit);
}

const latLon = (p: MapPoint) => ({ lat: p.latitude, lon: p.longitude });

/** Under this, the vehicle is at the place. */
const HERE_M = 30;
/** Further from the road than this, the vehicle is not on it. */
const ON_ROAD_M = 100;
/** The server takes a stop up to this far from the road. */
const STOP_NEAR_ROAD_M = 500;

/** The way to a place. */
export interface Way {
  m: number;
  /** The place is behind. */
  passed: boolean;
  /** `m` is along the road; false: straight across. */
  byRoad: boolean;
  /** Not even beside the place yet. A few metres behind is neither this nor `passed`. */
  inFront: boolean;
}

/** `gaps`: along the road, one for each time it goes by; less than zero is behind. */
function wayByRoad(gaps: readonly number[], straight: number): Way {
  const ahead = gaps.filter((gap) => gap > -HERE_M);
  const passed = ahead.length === 0;
  const along = (passed ? gaps : ahead).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
  // The road is never shorter than the straight way.
  return { m: Math.max(Math.abs(along), straight), passed, byRoad: true, inFront: along > 0 };
}

/**
 * How far it still is, along the road. `passed`: every way the line goes by,
 * the target is behind. Without a line, or away from it, the straight distance
 * and never `passed`. `loop`: the line ends where it starts and is driven
 * round and round, so what is behind is ahead again after the rest of the way.
 */
export function metersAhead(
  line: readonly MapPoint[] | null,
  me: MapPoint,
  target: MapPoint,
  { loop = false } = {},
): Way {
  const straight = distanceM(latLon(me), latLon(target));
  const across: Way = { m: straight, passed: false, byRoad: false, inFront: false };
  if (!line || line.length < 2) return across;
  const mine = passes(line, me);
  const theirs = passes(line, target);
  if (nearest(mine).offM > ON_ROAD_M || nearest(theirs).offM > STOP_NEAR_ROAD_M) return across;
  const roundM = loop ? lengthOf(line) : 0;
  const gaps = mine.flatMap((a) =>
    theirs.map((b) => {
      const gap = b.alongM - a.alongM;
      return gap > -HERE_M ? gap : gap + roundM;
    }),
  );
  return wayByRoad(gaps, straight);
}

/** For the card "Next": only the road says how far it is to drive, and only to a place still to come. */
export const metresToDrive = (way: Way | null): number | null => (way?.byRoad && !way.passed ? way.m : null);

/** For "… ahead" in the voice: only while the road says that the place is in front. */
export const metresInFront = (way: Way | null): number | null => (way?.byRoad && way.inFront ? way.m : null);

/** The part of an e-trike's loop from the last stop it reached to the next one. */
export interface LoopLeg {
  line: readonly MapPoint[];
  next: MapPoint;
  /** The last stop, along the line. */
  startM: number;
  /** From there to the next stop. */
  lengthM: number;
  /** Once round. */
  roundM: number;
}

const roundAgain = (m: number, roundM: number) => ((m % roundM) + roundM) % roundM;

/**
 * A loop is often one road out and back, so the line goes by most places
 * twice. The stops are on it in the order they are driven, and that tells which
 * of the two is meant. `next`: the place of the next stop in `stops`. Null: no
 * next stop, no road, or not the road of these stops.
 */
export function loopLeg(
  line: readonly MapPoint[] | null,
  stops: readonly MaybePinned[],
  next: number,
): LoopLeg | null {
  const place = stops[next] && stopPoint(stops[next]);
  if (!line || line.length < 2 || !place) return null;
  const along: number[] = [];
  for (const stop of stops) {
    const pin = stopPoint(stop);
    const before = along.at(-1) ?? 0;
    const found = pin && passes(line, pin).find((p) => p.alongM >= before && p.offM <= STOP_NEAR_ROAD_M);
    if (!found) return null;
    along.push(found.alongM);
  }
  const roundM = lengthOf(line);
  const startM = along.at(next - 1)!;
  return { line, next: place, startM, lengthM: roundAgain(along[next] - startM, roundM), roundM };
}

/** A stop counts as reached some way before its pin. */
const REACHED_BEFORE_M = 150;

/**
 * How far the vehicle is from the last stop, along the leg; more than the leg
 * is long: it drove past the next stop. `from`: where it came from, so which
 * way it drives. Null: not on the road, or it could be at two places of the leg.
 */
export function placeOnLeg(leg: LoopLeg, me: MapPoint, from: MapPoint | null): number | null {
  const { line, startM, lengthM, roundM } = leg;
  const mine = passes(line, me);
  if (nearest(mine).offM > ON_ROAD_M) return null;
  const before = from ? passes(line, from) : [];
  const furthest = from ? 2 * distanceM(latLon(from), latLon(me)) + HERE_M : 0;
  const thisWay = mine.filter((a) =>
    before.some((b) => {
      const driven = roundAgain(a.alongM - b.alongM, roundM);
      return driven > 0 && driven <= furthest;
    }),
  );
  const sinceLast = (thisWay.length > 0 ? thisWay : mine).map(({ alongM }) => {
    const m = roundAgain(alongM - startM, roundM);
    return m > lengthM + HERE_M && roundM - m <= REACHED_BEFORE_M ? m - roundM : m;
  });
  const onLeg = sinceLast.filter((m) => m <= lengthM + HERE_M);
  if (onLeg.length === 0) return Math.min(...sinceLast);
  const first = Math.min(...onLeg);
  // Where the road turns, both are the same place.
  return Math.max(...onLeg) - first <= 2 * HERE_M ? first : null;
}

/** The way from there (`placeOnLeg`) to the next stop, or to someone on the road before it. Null: they are not on this leg. */
export function wayOnLeg(leg: LoopLeg, atM: number, me: MapPoint, place: MapPoint): Way | null {
  const { line, next, startM, lengthM, roundM } = leg;
  const isNext = place.latitude === next.latitude && place.longitude === next.longitude;
  const places = isNext
    ? [lengthM]
    : passes(line, place)
        .map(({ alongM }) => roundAgain(alongM - startM, roundM))
        .filter((m) => m <= lengthM);
  if (places.length === 0) return null;
  return wayByRoad(
    places.map((m) => m - atM),
    distanceM(latLon(me), latLon(place)),
  );
}

/** Where a vehicle came from. */
export interface Trail {
  from: MapPoint | null;
  at: MapPoint | null;
}

export const NO_TRAIL: Trail = { from: null, at: null };

/** Less than this may be the phone's position jumping, not the vehicle moving. */
const MOVED_M = 30;

/** The next one for where the vehicle is now; the same object when nothing changed. */
export function trailStep(trail: Trail, me: MapPoint | null): Trail {
  if (!me) return NO_TRAIL;
  if (trail.at && distanceM(latLon(trail.at), latLon(me)) < MOVED_M) return trail;
  return { from: trail.at, at: me };
}

/** "here", "120 m", "1.2 km". */
export function distanceText(m: number): string {
  if (m < HERE_M) return "here";
  const tens = Math.round(m / 10) * 10;
  return tens < 1000 ? `${tens} m` : `${(m / 1000).toFixed(1)} km`;
}

/** "follow" and "route" are the driver's two buttons; "moved": they moved the map themselves. */
export type LguMapView = "follow" | "route" | "moved";

/** What the map keeps in view; null: leave it where the driver put it. */
export function mapFocus(view: LguMapView, knowsMe: boolean): "me" | "route" | null {
  if (view === "moved") return null;
  return view === "follow" && knowsMe ? "me" : "route";
}

const STATE_WORDS: Record<LguMapStop["state"], string | null> = {
  passed: "passed",
  next: "next stop",
  later: null,
  lastReached: "last reached",
};

/** The pin for a screen reader. */
export function stopLabel(stop: LguMapStop, kind: LguMapKind): string {
  const people = stop.badge ? `${stop.badge} ${kind === "etrike" ? "waiting" : "booked"}` : null;
  return [`Stop ${stop.ordinal}`, stop.title, STATE_WORDS[stop.state], people].filter(Boolean).join(", ");
}

/** What a pin says besides its name: the second line of the bubble a tap opens. */
export function besidesName(label: string | undefined, name: string): string | undefined {
  const rest = (label ?? "")
    .replace(name, "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
  return rest ? rest[0]!.toUpperCase() + rest.slice(1) : undefined;
}
