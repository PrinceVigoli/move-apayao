export interface TrailPoint {
  lat: number;
  lon: number;
  capturedAt: Date;
  accuracyM: number | null;
  isMocked: boolean;
}

export type DistanceSource = "gps" | "gps_partial" | "no_gps";

export interface TrailDistance {
  distanceKm: number | null;
  source: DistanceSource;
  keptPoints: number;
}

/** Fixes reporting a worse accuracy are dropped (trails here, reached-stop detection in etrike-position). */
export const MAX_ACCURACY_M = 50;
const MAX_SPEED_KMH = 80;
const JITTER_FLOOR_M = 10;
const MIN_KEPT_POINTS = 10;
/** A silence longer than this makes a trail partial; road matching bridges only shorter ones. */
export const MAX_GAP_MS = 3 * 60_000;
const MIN_SPAN_RATIO = 0.8;
const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Sums GPS trail distance inside [windowStart, windowEnd]. Distance is measured
 * from an anchor point: impossible jumps are discarded and sub-jitter moves are
 * skipped, both keeping the anchor so slow real movement still accumulates.
 * Jitter-skipped points still count as kept for coverage (they prove presence).
 */
export function computeTrailDistance(
  points: TrailPoint[],
  windowStart: Date,
  windowEnd: Date,
): TrailDistance {
  const start = windowStart.getTime();
  const end = windowEnd.getTime();
  const { kept, meters } = walkTrail(points, start, end);

  if (kept.length < MIN_KEPT_POINTS) {
    return { distanceKm: null, source: "no_gps", keptPoints: kept.length };
  }

  let hasGap = false;
  for (let i = 1; i < kept.length; i++) {
    if (kept[i].capturedAt.getTime() - kept[i - 1].capturedAt.getTime() > MAX_GAP_MS) {
      hasGap = true;
      break;
    }
  }
  const span = kept[kept.length - 1].capturedAt.getTime() - kept[0].capturedAt.getTime();
  const shortSpan = span < MIN_SPAN_RATIO * (end - start);

  return {
    distanceKm: meters / 1000,
    source: hasGap || shortSpan ? "gps_partial" : "gps",
    keptPoints: kept.length,
  };
}

/**
 * The points `computeTrailDistance` keeps, in time order: inside the window,
 * not mocked, accuracy ≤ 50 m, and not an impossible jump (> 80 km/h from the
 * anchor). Road matching (lib/road-match.ts) sends exactly these to OSRM.
 */
export function keptTrailPoints(points: TrailPoint[], windowStart: Date, windowEnd: Date): TrailPoint[] {
  return walkTrail(points, windowStart.getTime(), windowEnd.getTime()).kept;
}

function walkTrail(points: TrailPoint[], start: number, end: number): { kept: TrailPoint[]; meters: number } {
  const usable = points
    .filter(
      (p) =>
        !p.isMocked &&
        !(p.accuracyM !== null && p.accuracyM > MAX_ACCURACY_M) &&
        p.capturedAt.getTime() >= start &&
        p.capturedAt.getTime() <= end,
    )
    .sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());

  const kept: TrailPoint[] = [];
  let anchor: TrailPoint | null = null;
  let meters = 0;
  for (const p of usable) {
    if (!anchor) {
      anchor = p;
      kept.push(p);
      continue;
    }
    const d = haversineMeters(anchor, p);
    const seconds = (p.capturedAt.getTime() - anchor.capturedAt.getTime()) / 1000;
    if (seconds > 0 ? (d / seconds) * 3.6 > MAX_SPEED_KMH : d > JITTER_FLOOR_M) continue;
    kept.push(p);
    if (d < JITTER_FLOOR_M) continue;
    meters += d;
    anchor = p;
  }
  return { kept, meters };
}
