import { computeDrivingRoute, type RoutePoint } from "./google-routes";
import { logger } from "./logger";
import { fetchOsrmLine, type OsrmLineOptions } from "./osrm-line";
import { encodePolyline } from "./road-match";

/** The road from the pickup to the destination, which a c-trike fare is made from. */
export interface RoadRoute {
  distanceKm: number;
  durationSeconds: number | null;
  /** Precision 5, also when it comes from OSRM: the apps draw both the same way. */
  encodedPolyline: string | null;
  source: "google_routes" | "osrm";
}

/**
 * Metres. OSRM starts at the nearest road it knows, however far away that is.
 * Past this a road is missing from the map, and the fare would leave it out.
 */
const MAX_OFF_ROAD_M = 500;

/**
 * The fare is worked out twice, for the button and at the booking. Both must
 * use the same road, also when Google answers only one of them: otherwise the
 * ride is booked at another price than the button said.
 */
const KEPT_MS = 10 * 60_000;
const MAX_KEPT = 500;
/** The one not used for longest comes first. */
const kept = new Map<string, { road: RoadRoute; until: number }>();

function keptRoad(key: string): RoadRoute | undefined {
  for (const [oldest, { until }] of kept) {
    if (until > Date.now()) break;
    kept.delete(oldest);
  }
  return kept.get(key)?.road;
}

async function googleRoad(from: RoutePoint, to: RoutePoint): Promise<RoadRoute | null> {
  const { distanceKm, durationSeconds, encodedPolyline, source } = await computeDrivingRoute([from, to]);
  return source === "google_routes" ? { distanceKm, durationSeconds, encodedPolyline, source } : null;
}

async function ownRoad(from: RoutePoint, to: RoutePoint, options: OsrmLineOptions): Promise<RoadRoute | null> {
  const line = await fetchOsrmLine([from, to], { ...options, maxOffRoadM: MAX_OFF_ROAD_M });
  const leg = line?.legs[0];
  if (!line || !leg) return null;
  logger.info("Google gave no road; the fare uses our own road service");
  return {
    distanceKm: leg.meters / 1000,
    durationSeconds: leg.seconds,
    encodedPolyline: encodePolyline(line.points.map(({ lat, lon }): [number, number] => [lat, lon]), 5),
    source: "osrm",
  };
}

/**
 * The road from Google, else from our own road service. Google can stop
 * answering for the rest of a day (its daily limit, its billing), and without a
 * road nobody can book. Null when neither knows the road: a fare is never made
 * from a straight line. Never throws. Never call this inside a transaction or a lock.
 */
export async function findRoadRoute(from: RoutePoint, to: RoutePoint, options: OsrmLineOptions = {}): Promise<RoadRoute | null> {
  const key = [from, to].map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join("|");
  let road = keptRoad(key) ?? (await googleRoad(from, to)) ?? (await ownRoad(from, to, options));
  if (road) {
    // Asked for twice at the same moment, the first answer counts: it is on a button already.
    road = keptRoad(key) ?? road;
    kept.delete(key);
    if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value!);
    kept.set(key, { road, until: Date.now() + KEPT_MS });
  }
  return road;
}
