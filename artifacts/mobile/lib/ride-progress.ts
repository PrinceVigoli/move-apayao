/**
 * How far the ride is along its road line: the words "About 11 min · 3.8 km
 * left", the bar, and the driven part of the line on the map. Pure, so it is
 * unit tested with node:test.
 */
import { decodeRoutePolyline } from "@workspace/api-client-react";
import { kmText } from "./fare-view";
import { distanceMeters } from "./terminal-pickup";
import type { DriverLocation } from "./tracking-retry";
import { minutesForKm, minutesText } from "./trip-minutes";

interface RoadPoint {
  latitude: number;
  longitude: number;
}

/** Further from the road than this, the way left is not known. */
const BESIDE_ROAD_M = 100;
/** The vehicle can roll or turn back a little; further back is no way to count from. */
const BACK_M = 50;
/** Further ahead than any tricycle can have come since then: a wrong position. */
const AHEAD_M = 100;
const TOP_SPEED_MS = 25;
/** What a tricycle can well have driven in a time without signal. */
const USUAL_SPEED_MS = 8;
/** Positions come every few seconds; after a longer time than this some are missing. */
const GAP_S = 25;
/** So far from its start the ride can be at once, and so fast a quick one goes from then on. */
const START_M = 50;
const QUICK_SPEED_MS = 12.5;

const metres = (a: RoadPoint, b: RoadPoint): number =>
  distanceMeters({ lat: a.latitude, lon: a.longitude }, { lat: b.latitude, lon: b.longitude });

const between = (a: RoadPoint, b: RoadPoint, share: number): RoadPoint => ({
  latitude: a.latitude + (b.latitude - a.latitude) * share,
  longitude: a.longitude + (b.longitude - a.longitude) * share,
});

interface Road {
  points: readonly RoadPoint[];
  /** Metres from the start to each point. */
  at: readonly number[];
  length: number;
}

function readRoad(polyline: string | null | undefined): Road | null {
  const points = polyline ? decodeRoutePolyline(polyline) : [];
  const at = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1]! + metres(points[i - 1]!, points[i]!));
  const length = at.at(-1)!;
  return length > 0 ? { points, at, length } : null;
}

/** A place on the road, in metres from its start, and how far beside it the vehicle is. */
interface Place {
  at: number;
  beside: number;
}

/** The place nearest to `from` on the piece of road that ends at point `i`. */
function nearestOnPiece(road: Road, i: number, from: RoadPoint): Place {
  const [a, b] = [road.points[i - 1]!, road.points[i]!];
  const wide = Math.cos((a.latitude * Math.PI) / 180);
  const [x, y] = [(b.longitude - a.longitude) * wide, b.latitude - a.latitude];
  const along = (from.longitude - a.longitude) * wide * x + (from.latitude - a.latitude) * y;
  const share = Math.min(1, Math.max(0, along / (x * x + y * y || 1)));
  return {
    at: road.at[i - 1]! + (road.at[i]! - road.at[i - 1]!) * share,
    beside: metres(from, between(a, b, share)),
  };
}

export interface RideMemory {
  tripId: number;
  polyline: string | null | undefined;
  road: Road | null;
  /** Metres driven, as last known; null before the first time. */
  driven: number | null;
  /** The furthest it has been. */
  furthest: number;
  /** When it was at `driven`, by the server's clock; 0 when not known. */
  ts: number;
  /** Metres still to go; null while the newest position does not say it. */
  left: number | null;
}

/**
 * The way left after the newest position; `position` is null when that one is
 * old. The memory tells apart two parts of the road that lie near each other,
 * or on each other when the road goes out and back. The first place comes from
 * the time since the ride began: both times are the server's. The same position
 * again gives the same answer.
 */
export function rememberRide(
  memory: RideMemory | null,
  seen: {
    tripId: number;
    polyline: string | null | undefined;
    /** False while only the live stream said that the ride began: its start time is still to come. */
    startKnown: boolean;
    startedAt: string | null | undefined;
    position: Pick<DriverLocation, "lat" | "lon" | "ts"> | null;
  },
): RideMemory {
  const { tripId, polyline, startKnown, startedAt, position } = seen;
  const ride: RideMemory =
    memory?.tripId === tripId && memory.polyline === polyline
      ? memory
      : { tripId, polyline, road: readRoad(polyline), driven: null, furthest: 0, ts: 0, left: null };
  const { road, driven, furthest, ts } = ride;
  if (!road || !position || (driven === null && !startKnown)) return { ...ride, left: null };

  const from = { latitude: position.lat, longitude: position.lon };
  /** Seconds from then to this position; null when one of the times is not known. */
  const since = (then: number) =>
    then > 0 && position.ts > 0 ? Math.max(0, position.ts - then) / 1000 : null;
  const gap = since(ts);
  const reach = driven !== null && gap !== null ? driven + AHEAD_M + gap * TOP_SPEED_MS : Infinity;
  const pieces = road.points.slice(1).map((_, i) => nearestOnPiece(road, i + 1, from));
  // Each time the road comes near has its own nearest place.
  const places = pieces.filter(
    ({ at, beside }, i) =>
      beside <= BESIDE_ROAD_M &&
      beside <= (pieces[i - 1]?.beside ?? Infinity) &&
      beside <= (pieces[i + 1]?.beside ?? Infinity) &&
      at >= furthest - BACK_M &&
      at <= reach,
  );
  // The one that fits best: near the vehicle and near the last place, or after a gap not
  // further on than it can well be by now. Of two that fit as well, on a road out and
  // back, the first.
  let soFar: number;
  if (driven !== null) {
    soFar = driven + (gap !== null && gap > GAP_S ? gap * USUAL_SPEED_MS : 0);
  } else {
    const riding = since(Date.parse(startedAt ?? ""));
    soFar = riding === null ? Infinity : START_M + riding * QUICK_SPEED_MS;
  }
  const misfit = ({ at, beside }: Place) => beside + Math.max(0, (driven ?? 0) - at, at - soFar) / 10 + at / 1000;
  const here = places.sort((a, b) => misfit(a) - misfit(b))[0];
  if (!here) return { ...ride, left: null };
  return {
    ...ride,
    driven: here.at,
    furthest: Math.max(furthest, here.at),
    ts: position.ts,
    left: road.length - here.at,
  };
}

/** "About 11 min · 3.8 km left". */
export function wayLeftText(left: number): string {
  if (left < 100) return "Almost there";
  const hundreds = Math.round(left / 100) * 100;
  const way = hundreds < 1000 ? `${hundreds} m` : kmText(hundreds / 1000);
  return `About ${minutesText(minutesForKm(left / 1000))} · ${way} left`;
}

/**
 * How much of the line under the three steps is filled: the middle step, on
 * board, stands at 45% of it and the last one at 80%. Until the first place is
 * known it waits at the middle step. Null without a road.
 */
export function rideBarPercent({ road, driven }: RideMemory): number | null {
  return road && 45 + 35 * ((driven ?? 0) / road.length);
}

/** The driven part of the road and the rest; they meet in one point. */
export function splitRoad(points: readonly RoadPoint[], driven: number | null): [RoadPoint[], RoadPoint[]] {
  if (!driven) return [[], [...points]];
  let before = 0;
  for (let i = 1; i < points.length; i++) {
    const length = metres(points[i - 1]!, points[i]!);
    if (before + length > driven) {
      const here = between(points[i - 1]!, points[i]!, (driven - before) / length);
      return [[...points.slice(0, i), here], [here, ...points.slice(i)]];
    }
    before += length;
  }
  return [[...points], []];
}
