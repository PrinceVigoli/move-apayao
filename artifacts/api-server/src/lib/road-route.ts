import { computeDrivingRoute, type RoutePoint } from "./google-routes";
import { logger } from "./logger";
import { fetchOsrmLine, type OsrmLineOptions } from "./osrm-line";
import { ROAD_SHORTER_MAX_KM } from "./pickup-leg";
import { encodePolyline } from "./road-match";
import { haversineKm } from "./service-area";

/** The road from the pickup to the destination, which a c-trike fare is made from. */
export interface RoadRoute {
  distanceKm: number;
  durationSeconds: number | null;
  /** Precision 5, also when it comes from OSRM: the apps draw both the same way. */
  encodedPolyline: string | null;
  source: "google_routes" | "osrm";
}

/**
 * The road from Google, else from our own road service. Google can stop
 * answering for the rest of a day (its daily limit, its billing), and without a
 * road nobody can book. Null when neither knows the road: a fare is never made
 * from a straight line. Never throws. Never call this inside a transaction or a lock.
 */
export async function findRoadRoute(from: RoutePoint, to: RoutePoint, options: OsrmLineOptions = {}): Promise<RoadRoute | null> {
  const { distanceKm, durationSeconds, encodedPolyline, source } = await computeDrivingRoute([from, to]);
  if (source === "google_routes") return { distanceKm, durationSeconds, encodedPolyline, source };

  const own = await fetchOsrmLine([from, to], options);
  const leg = own?.legs[0];
  if (!own || !leg) return null;
  const ownKm = leg.meters / 1000;
  // One end lies on a road that is missing from the map: far too low for a fare.
  if (ownKm < haversineKm(from, to) - ROAD_SHORTER_MAX_KM) {
    logger.warn({ ownKm }, "OSRM's road is shorter than the straight line; not used for a fare");
    return null;
  }
  logger.info("Google gave no road; the fare uses our own road service");
  return {
    distanceKm: ownKm,
    durationSeconds: leg.seconds,
    encodedPolyline: encodePolyline(own.points.map(({ lat, lon }): [number, number] => [lat, lon]), 5),
    source: "osrm",
  };
}
