import { DISPATCH_LOCATION_FRESH_MS } from "./freshness";
import { logger } from "./logger";
import { findNearestCandidates } from "./matching";
import { OsrmError, fetchOsrmJson, osrmBaseUrl } from "./osrm-client";
import { haversineKm } from "./service-area";
import type { RequestedClass } from "./service-class";
import { getBestDriverLocations } from "./vehicles";

/**
 * The c-trike's road to the pickup, which the fare pays for since release 2
 * (driver, then passenger, then destination). OSRM gives the road km; when it
 * is off, slow or has no road, the answer is a marked guess from the straight
 * line, so a booking or an offer never waits long and never fails here.
 * Never call these inside a transaction or a lock.
 */

/** Someone is waiting for the answer: far shorter than the usual OSRM limit. */
export const PICKUP_LEG_TIMEOUT_MS = 1_500;

/** Roads here are about this much longer than the straight line. */
export const STRAIGHT_LINE_FACTOR = 1.3;

/**
 * OSRM measures from the nearest road it knows. A little shorter than the
 * straight line is normal; more than this means that a point is on a road
 * missing from the map, and the distance is too low to pay the driver by.
 */
export const ROAD_SHORTER_MAX_KM = 0.2;

export interface LatLon {
  lat: number;
  lon: number;
}

export interface DriverPosition extends LatLon {
  driverId: string;
}

export interface PickupLeg {
  /** Kilometres, 3 decimals. */
  km: number;
  /** `straight_line` = a guess; screens say "about". */
  source: "osrm" | "straight_line";
}

export interface QuoteOptions {
  /** Overrides `OSRM_URL` (tests). */
  osrmUrl?: string | null;
  fetchImpl?: typeof fetch;
  /** OSRM just failed in this run: do not wait for it again. */
  skipOsrm?: boolean;
  /** OSRM did not answer. One driver without a road is not a failure. */
  onOsrmFailure?: () => void;
}

const roundKm = (km: number) => Math.round(km * 1000) / 1000;
const coord = (p: LatLon) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`;

/** Road metres to the pickup, one entry per driver; null where OSRM has no usable distance. */
async function fetchTableMeters(
  baseUrl: string,
  pickup: LatLon,
  from: readonly DriverPosition[],
  fetchImpl?: typeof fetch,
): Promise<(number | null)[]> {
  const url =
    `${baseUrl}/table/v1/driving/${[...from, pickup].map(coord).join(";")}` +
    `?sources=${from.map((_, i) => i).join(";")}&destinations=${from.length}&annotations=distance`;
  const { status, ok, body } = await fetchOsrmJson(url, fetchImpl, PICKUP_LEG_TIMEOUT_MS);
  const table = body as { code?: unknown; distances?: unknown } | null;
  if (!ok || table?.code !== "Ok" || !Array.isArray(table.distances)) {
    throw new OsrmError(`HTTP ${status}, no distance table (code ${String(table?.code)})`);
  }
  const rows = table.distances as unknown[];
  return from.map((_, i) => {
    const row = rows[i];
    const meters: unknown = Array.isArray(row) ? row[0] : null;
    return typeof meters === "number" && Number.isFinite(meters) && meters >= 0 ? meters : null;
  });
}

/**
 * Every driver's leg to the pickup, with at most one OSRM call. Callers pass
 * at most 20 drivers (OSRM refuses tables over 100 points). Never throws.
 */
export async function quotePickupLegs(
  pickup: LatLon,
  from: readonly DriverPosition[],
  options: QuoteOptions = {},
): Promise<Map<string, PickupLeg>> {
  const baseUrl = options.skipOsrm ? null : osrmBaseUrl(options.osrmUrl);
  let meters: (number | null)[] = [];
  if (baseUrl && from.length > 0) {
    try {
      meters = await fetchTableMeters(baseUrl, pickup, from, options.fetchImpl);
    } catch (err) {
      logger.warn({ err, drivers: from.length }, "OSRM pickup distance failed; using the straight line");
      options.onOsrmFailure?.();
    }
  }
  return new Map(
    from.map((driver, i): [string, PickupLeg] => {
      const straightKm = haversineKm(driver, pickup);
      const road = meters[i] ?? null;
      return [
        driver.driverId,
        road === null || road / 1000 < straightKm - ROAD_SHORTER_MAX_KM
          ? { km: roundKm(straightKm * STRAIGHT_LINE_FACTOR), source: "straight_line" }
          : { km: roundKm(road / 1000), source: "osrm" },
      ];
    }),
  );
}

/**
 * Where these drivers are now. A driver with no position, or only one older
 * than dispatch accepts, is left out: an old place would give a wrong fare.
 */
export async function freshDriverPositions(driverIds: string[]): Promise<Map<string, DriverPosition>> {
  const oldest = Date.now() - DISPATCH_LOCATION_FRESH_MS;
  const fresh = new Map<string, DriverPosition>();
  for (const [driverId, at] of await getBestDriverLocations(driverIds)) {
    if (at.capturedAt.getTime() >= oldest) fresh.set(driverId, { driverId, lat: at.lat, lon: at.lon });
  }
  return fresh;
}

/**
 * The leg of the nearest c-trike that dispatch could offer this ride to. (At a
 * terminal the first offer goes to the head of its queue; the estimate still
 * uses the nearest.) Null = nobody is online, or the search itself failed;
 * the fare is then for the trip only. Never throws.
 */
export async function quoteNearestPickupLeg(
  pickup: LatLon,
  passengerCount: number,
  requested: RequestedClass,
  radiusKm: number,
): Promise<PickupLeg | null> {
  try {
    const candidates = await findNearestCandidates(pickup.lat, pickup.lon, passengerCount, radiusKm, new Set(), requested);
    const positions = await freshDriverPositions(candidates.map((c) => c.driverId));
    const nearest = candidates.map((c) => positions.get(c.driverId)).find((p) => p !== undefined);
    if (!nearest) return null;
    return (await quotePickupLegs(pickup, [nearest])).get(nearest.driverId) ?? null;
  } catch (err) {
    logger.warn({ err }, "Nearest c-trike lookup failed (non-fatal); the fare covers the trip only");
    return null;
  }
}
