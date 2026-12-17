import { FUTURE_FIX_SKEW_MS, LIVE_POSITION_MAX_AGE_MS } from "./freshness";
import { OUTSIDE_APAYAO_MESSAGE, isInsideApayao } from "./charging-stations";
import { logger } from "./logger";
import { OSRM_TIMEOUT_MS, OsrmError, fetchOsrmJson, osrmBaseUrl } from "./osrm-client";
import { NAVIGABLE } from "./trip-status";

/**
 * Part 25: the in-app navigation route proxy for MOVE Trike Driver. The app
 * never calls OSRM (it is on the private network); the server picks the
 * destination from the trip, asks OSRM for a route with steps, and adds an
 * English instruction to each step. When OSRM is not configured or fails,
 * the caller answers 503 NAV_UNAVAILABLE and the app offers Google Maps.
 */

export type NavLeg = "to_pickup" | "to_dropoff";

export interface LatLon {
  lat: number;
  lon: number;
}

export interface NavDestination extends LatLon {
  address: string | null;
}

export interface NavTarget {
  leg: NavLeg;
  destination: NavDestination;
}

export interface NavManeuver {
  /** OSRM maneuver type: depart, turn, continue, new name, fork, roundabout, arrive, … */
  type: string;
  /** OSRM modifier: uturn, sharp/slight left/right, left, right, straight; null when absent. */
  modifier: string | null;
  location: LatLon;
  bearingAfter: number | null;
  /** Roundabout exit number; null when not a roundabout. */
  exit: number | null;
}

export interface NavStepInput {
  maneuver: NavManeuver;
  /** Distance driven after this maneuver, to the next one. */
  distanceM: number;
  durationS: number;
  /** Road name; "" when OSM has none (most Apayao roads). */
  name: string;
  ref: string | null;
}

export interface NavStep extends NavStepInput {
  instruction: string;
}

export interface NavRoute {
  leg: NavLeg;
  destination: NavDestination;
  distanceM: number;
  durationS: number;
  /** Encoded polyline, precision 6. */
  polyline: string;
  steps: NavStep[];
}

// ── Destination ─────────────────────────────────────────────────────────────

interface NavigableTrip {
  status: string;
  pickupLat: number;
  pickupLon: number;
  pickupAddress: string | null;
  dropoffLat: number;
  dropoffLon: number;
  dropoffAddress: string | null;
}

/**
 * The destination comes from the trip, never from the client: the pickup
 * while `accepted`, the drop-off while `in_progress`. Null for any other
 * status (the route answers 409).
 */
export function navigationTarget(trip: NavigableTrip): NavTarget | null {
  if (!(NAVIGABLE as readonly string[]).includes(trip.status)) return null;
  return trip.status === "accepted"
    ? { leg: "to_pickup", destination: { lat: trip.pickupLat, lon: trip.pickupLon, address: trip.pickupAddress } }
    : { leg: "to_dropoff", destination: { lat: trip.dropoffLat, lon: trip.dropoffLon, address: trip.dropoffAddress } };
}

// ── Query and origin ────────────────────────────────────────────────────────

export type NavigationQuery =
  | { ok: true; tripId: number; from: LatLon | null }
  | { ok: false; error: string };

const single = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * `tripId` is required. `fromLat` and `fromLon` come together or not at all,
 * and must be inside Apayao (a swapped pair lands outside it).
 */
export function parseNavigationQuery(query: Record<string, unknown>): NavigationQuery {
  const rawId = single(query.tripId);
  const tripId = rawId !== undefined && /^\d+$/.test(rawId) ? Number(rawId) : NaN;
  if (!Number.isSafeInteger(tripId) || tripId <= 0) return { ok: false, error: "A valid tripId is required" };

  const rawLat = single(query.fromLat);
  const rawLon = single(query.fromLon);
  if (rawLat === undefined && rawLon === undefined && query.fromLat === undefined && query.fromLon === undefined) {
    return { ok: true, tripId, from: null };
  }
  if (rawLat === undefined || rawLon === undefined || rawLat.trim() === "" || rawLon.trim() === "") {
    return { ok: false, error: "Send fromLat and fromLon together" };
  }
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { ok: false, error: "fromLat and fromLon must be numbers" };
  if (!isInsideApayao(lat, lon)) return { ok: false, error: OUTSIDE_APAYAO_MESSAGE };
  return { ok: true, tripId, from: { lat, lon } };
}

/**
 * The route starts at the client's position when it sent one; otherwise at
 * the server's latest fix if it is live (LIVE_POSITION_MAX_AGE_MS) and
 * inside Apayao. Null when there is neither.
 */
export function pickOrigin(
  client: LatLon | null,
  server: (LatLon & { capturedAt: Date }) | null,
  now: Date,
): LatLon | null {
  if (client) return client;
  if (!server) return null;
  const ageMs = now.getTime() - server.capturedAt.getTime();
  if (ageMs >= LIVE_POSITION_MAX_AGE_MS) return null;
  // A fix dated after now is not trusted beyond a small clock skew.
  if (ageMs < -FUTURE_FIX_SKEW_MS) return null;
  if (!isInsideApayao(server.lat, server.lon)) return null;
  return { lat: server.lat, lon: server.lon };
}

// ── Instructions ────────────────────────────────────────────────────────────

/** "200 m" (to 10 m) under 1 km, "1.2 km" under 10 km, "12 km" above. */
export function formatDistance(meters: number): string {
  const m = Math.max(0, meters);
  const tens = Math.round(m / 10) * 10;
  if (tens < 1000) return `${tens} m`;
  const km = m / 1000;
  if (km >= 10) return `${Math.round(km)} km`;
  return `${Number(km.toFixed(1))} km`;
}

export function ordinal(n: number): string {
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  const suffix = ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];

function compass(bearing: number): string {
  return COMPASS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]!;
}

/** The road to name in an instruction: the OSM name, else its ref, else null. */
function roadLabel(step: NavStepInput): string | null {
  const name = step.name.trim();
  if (name) return name;
  const ref = step.ref?.trim();
  return ref ? ref.split(/\s*;\s*/).join(" / ") : null;
}

/** "left" or "right" from a modifier, ignoring slight/sharp; null otherwise. */
function side(modifier: string | null): "left" | "right" | null {
  if (!modifier) return null;
  if (modifier.endsWith("left")) return "left";
  if (modifier.endsWith("right")) return "right";
  return null;
}

/** "Turn left", "Turn slightly right", "Turn sharply left", "Go straight", "Make a U-turn"; null without a modifier. */
function turnPhrase(modifier: string | null): string | null {
  switch (modifier) {
    case "uturn":
      return "Make a U-turn";
    case "straight":
      return "Go straight";
    case "slight left":
      return "Turn slightly left";
    case "slight right":
      return "Turn slightly right";
    case "sharp left":
      return "Turn sharply left";
    case "sharp right":
      return "Turn sharply right";
    case "left":
      return "Turn left";
    case "right":
      return "Turn right";
    default:
      return null;
  }
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Below this a "Continue for …" distance is noise. */
const MIN_CONTINUE_M = 10;

/**
 * The English instruction for one OSRM step (Part 25). The road name is used
 * only when OSM has one. `leg` names the arrival ("… at the pickup").
 */
export function stepInstruction(step: NavStepInput, leg?: NavLeg): string {
  const { type, modifier, exit, bearingAfter } = step.maneuver;
  const label = roadLabel(step);
  const onto = label ? ` onto ${label}` : "";

  if (type === "arrive") {
    if (leg === "to_pickup") return "You have arrived at the pickup";
    if (leg === "to_dropoff") return "You have arrived at the drop-off";
    return "You have arrived";
  }
  if (type === "depart") {
    const head = bearingAfter === null ? "Start driving" : `Head ${compass(bearingAfter)}`;
    return label ? `${head} on ${label}` : head;
  }
  if (modifier === "uturn") return `Make a U-turn${onto}`;

  const straightOn = modifier === null || modifier === "straight";
  const continueFor = () => {
    if (label) return `Continue on ${label} for ${formatDistance(step.distanceM)}`;
    return step.distanceM < MIN_CONTINUE_M ? "Continue" : `Continue for ${formatDistance(step.distanceM)}`;
  };
  const turnSide = side(modifier);

  // No modifier: "Turn onto X" when the road is named, else plain "Continue".
  const turn = (prefix = "") => {
    const phrase = turnPhrase(modifier);
    if (phrase) return `${prefix}${prefix ? lowerFirst(phrase) : phrase}${onto}`;
    return label ? `${prefix}${prefix ? "turn" : "Turn"}${onto}` : "Continue";
  };
  // The road bends (continue / new name with a side): "Bear left", or "Turn sharply left".
  const bear = () =>
    !turnSide ? continueFor() : modifier?.startsWith("sharp ") ? `${turnPhrase(modifier)}${onto}` : `Bear ${turnSide}${onto}`;

  switch (type) {
    case "turn":
      return turn();
    case "end of road":
      return turn("At the end of the road, ");
    case "continue":
      return straightOn ? continueFor() : bear();
    case "new name":
      if (!straightOn) return bear();
      return label ? `Continue onto ${label}` : continueFor();
    case "fork":
      return `${turnSide ? `Keep ${turnSide}` : "Keep straight"}${onto}`;
    case "use lane":
      return turnSide ? `Keep ${turnSide}${onto}` : `Continue straight${onto}`;
    case "merge":
      return `${turnSide ? `Merge ${turnSide}` : "Merge"}${onto}`;
    case "on ramp":
      return `${turnSide ? `Take the ramp on the ${turnSide}` : "Take the ramp"}${onto}`;
    case "off ramp":
      return `${turnSide ? `Take the exit on the ${turnSide}` : "Take the exit"}${onto}`;
    case "roundabout":
    case "rotary":
      return exit !== null && exit > 0
        ? `At the roundabout, take the ${ordinal(exit)} exit${onto}`
        : `Enter the roundabout${onto}`;
    case "roundabout turn": {
      const phrase = turnPhrase(modifier);
      return phrase ? `At the roundabout, ${lowerFirst(phrase)}${onto}` : `Enter the roundabout${onto}`;
    }
    case "exit roundabout":
    case "exit rotary":
      return `Exit the roundabout${onto}`;
    default:
      // notification and any type OSRM adds later.
      return straightOn ? (modifier === null && label ? `Continue onto ${label}` : continueFor()) : turn();
  }
}

// ── OSRM request and response ───────────────────────────────────────────────

const coord = (p: LatLon) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`;

/** The Part 25 route URL; alternatives stay off (OSRM's default). */
export function buildRouteUrl(baseUrl: string, from: LatLon, to: LatLon): string {
  return (
    `${baseUrl.replace(/\/+$/, "")}/route/v1/driving/${coord(from)};${coord(to)}` +
    `?steps=true&overview=full&geometries=polyline6&annotations=distance,duration&continue_straight=default`
  );
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function parseStep(raw: unknown): NavStepInput {
  if (!isObj(raw) || !isObj(raw.maneuver)) throw new OsrmError("bad step");
  const { type, modifier, location, bearing_after: bearingAfter, exit } = raw.maneuver;
  if (typeof type !== "string" || !Array.isArray(location) || !isNum(location[0]) || !isNum(location[1])) {
    throw new OsrmError("bad maneuver");
  }
  if (!isNum(raw.distance) || !isNum(raw.duration)) throw new OsrmError("bad step totals");
  return {
    maneuver: {
      type,
      modifier: typeof modifier === "string" ? modifier : null,
      location: { lat: location[1], lon: location[0] },
      bearingAfter: isNum(bearingAfter) ? bearingAfter : null,
      exit: Number.isInteger(exit) ? (exit as number) : null,
    },
    distanceM: raw.distance,
    durationS: raw.duration,
    name: typeof raw.name === "string" ? raw.name : "",
    ref: typeof raw.ref === "string" && raw.ref.trim() ? raw.ref : null,
  };
}

/** Maps an OSRM `/route` body to the API shape. Throws OsrmError unless it is a usable Ok route. */
export function mapOsrmRoute(body: unknown, target: NavTarget): NavRoute {
  if (!isObj(body)) throw new OsrmError("not an object");
  if (body.code !== "Ok") throw new OsrmError(`code ${String(body.code)}`);
  const route = Array.isArray(body.routes) ? body.routes[0] : undefined;
  if (!isObj(route) || !isNum(route.distance) || !isNum(route.duration) || typeof route.geometry !== "string") {
    throw new OsrmError("no usable route");
  }
  if (!Array.isArray(route.legs) || route.legs.length === 0) throw new OsrmError("no legs");
  const steps = route.legs.flatMap((leg: unknown) => {
    if (!isObj(leg) || !Array.isArray(leg.steps)) throw new OsrmError("bad leg");
    return leg.steps.map(parseStep);
  });
  return {
    leg: target.leg,
    destination: target.destination,
    distanceM: route.distance,
    durationS: route.duration,
    polyline: route.geometry,
    steps: steps.map((s) => ({ ...s, instruction: stepInstruction(s, target.leg) })),
  };
}

export interface NavigationOptions {
  /** OSRM origin; defaults to OSRM_URL. Empty means not configured. */
  osrmUrl?: string | null;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export type NavigationResult =
  | { ok: true; route: NavRoute }
  | { ok: false; reason: "not_configured" | "osrm_failed" };

/** "Not configured" is logged once per process, not on every request. */
let loggedNotConfigured = false;

/** Never throws: any OSRM problem is `{ ok: false }` (503 NAV_UNAVAILABLE), and is logged. */
export async function fetchNavigationRoute(
  from: LatLon,
  target: NavTarget,
  options: NavigationOptions = {},
): Promise<NavigationResult> {
  const baseUrl = osrmBaseUrl(options.osrmUrl);
  if (!baseUrl) {
    if (!loggedNotConfigured) {
      loggedNotConfigured = true;
      logger.info("OSRM_URL not set; in-app navigation unavailable");
    }
    return { ok: false, reason: "not_configured" };
  }
  try {
    const url = buildRouteUrl(baseUrl, from, target.destination);
    const { status, body } = await fetchOsrmJson(url, options.fetch ?? fetch, options.timeoutMs ?? OSRM_TIMEOUT_MS);
    try {
      return { ok: true, route: mapOsrmRoute(body, target) };
    } catch (error) {
      throw new OsrmError(`HTTP ${status}: ${(error as Error).message}`);
    }
  } catch (error) {
    logger.warn({ err: error, leg: target.leg }, "OSRM route failed; navigation unavailable");
    return { ok: false, reason: "osrm_failed" };
  }
}
