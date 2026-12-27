import { logger } from "./logger";
import { OsrmError, fetchOsrmJson, osrmBaseUrl } from "./osrm-client";
import type { LinePoint } from "./road-line";
import { decodePolyline } from "./road-match";

/**
 * The road through an ordered list of stops, from the self-hosted OSRM. Admin
 * actions ask for it, and a c-trike fare when Google gives no road: there a
 * passenger waits for the answer. Never call this inside a transaction or a lock.
 */

export interface OsrmLine {
  points: LinePoint[];
  /** One leg for each pair of stops. */
  legs: { seconds: number; meters: number }[];
}

export interface OsrmLineOptions {
  /** Overrides `OSRM_URL` (tests). */
  osrmUrl?: string | null;
  fetchImpl?: typeof fetch;
  /** Metres. No road when a stop is farther than this from the nearest road OSRM knows; without it any distance is taken. */
  maxOffRoadM?: number;
}

export function buildLineUrl(baseUrl: string, stops: readonly LinePoint[], maxOffRoadM?: number): string {
  const coords = stops.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
  const radiuses = maxOffRoadM === undefined ? "" : `&radiuses=${stops.map(() => maxOffRoadM).join(";")}`;
  return `${baseUrl}/route/v1/driving/${coords}?overview=full&geometries=polyline6&steps=false&continue_straight=default${radiuses}`;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parseLine(body: unknown, legCount: number): OsrmLine {
  const answer = body as { code?: unknown; routes?: { geometry?: unknown; legs?: { distance?: unknown; duration?: unknown }[] }[] } | null;
  if (answer?.code !== "Ok") throw new OsrmError(`code ${String(answer?.code)}`);
  const route = answer.routes?.[0];
  if (typeof route?.geometry !== "string" || !Array.isArray(route.legs) || route.legs.length !== legCount) {
    throw new OsrmError("no usable route");
  }
  const legs = route.legs.map(({ distance, duration }) => {
    if (!isNum(distance) || !isNum(duration)) throw new OsrmError("bad leg");
    return { seconds: Math.round(duration), meters: Math.round(distance) };
  });
  return { points: decodePolyline(route.geometry).map(([lat, lon]) => ({ lat, lon })), legs };
}

/** Never throws: null when OSRM is off, slow, or has no road through every stop. */
export async function fetchOsrmLine(stops: readonly LinePoint[], options: OsrmLineOptions = {}): Promise<OsrmLine | null> {
  const baseUrl = osrmBaseUrl(options.osrmUrl);
  if (!baseUrl) {
    logger.warn("OSRM_URL not set; no road line from the stops");
    return null;
  }
  try {
    const { status, ok, body } = await fetchOsrmJson(buildLineUrl(baseUrl, stops, options.maxOffRoadM), options.fetchImpl);
    if (!ok) throw new OsrmError(`HTTP ${status}, code ${String((body as { code?: unknown } | null)?.code)}`);
    return parseLine(body, stops.length - 1);
  } catch (err) {
    logger.warn({ err, stops: stops.length }, "OSRM road line failed");
    return null;
  }
}
