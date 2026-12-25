/**
 * In-app turn-by-turn navigation for the Trike Driver app (Part 25, Task 65):
 * the pure core. No React Native or expo imports, so node:test covers it.
 *
 * - `navProgress` snaps a fix to the route and says which maneuver is next.
 * - `voicePrompt` decides when to speak (start, ~300 m, ~50 m, arrival),
 *   each prompt once per step. The words live in navigation-phrases.ts.
 * - `shouldReroute` decides when the driver is off route and a new route may
 *   be fetched (3 good fixes or 10 s beyond 50 m, single-flight, 15 s apart).
 * - `shouldNudge` says when the driver is within 75 m of the pickup or the
 *   drop-off. It only prompts; the driver taps the action (rule 13).
 *
 * The route comes from GET /drivers/me/navigation/route (Task 64): polyline6
 * geometry, and steps whose maneuver location is `{ lat, lon }`.
 */

export type NavLeg = "to_pickup" | "to_dropoff";

export interface LatLon {
  lat: number;
  lon: number;
}

export interface NavManeuverInput {
  type: string;
  modifier: string | null;
  location: LatLon;
  bearingAfter: number | null;
  exit: number | null;
}

export interface NavStepInput {
  maneuver: NavManeuverInput;
  distanceM: number;
  durationS: number;
  name: string;
  ref: string | null;
  instruction: string;
}

export interface NavRouteInput {
  leg: NavLeg;
  destination: LatLon & { address?: string | null };
  distanceM: number;
  durationS: number;
  polyline: string;
  steps: NavStepInput[];
}

/** A position from the phone. `atMs` is the fix's own timestamp. */
export interface NavFix {
  lat: number;
  lon: number;
  accuracyM: number | null;
  atMs: number;
  headingDeg?: number | null;
  speedMps?: number | null;
}

// ── Thresholds (Part 25) ─────────────────────────────────────────────────────

/** Fixes less accurate than this keep the previous progress. */
export const NAV_FIX_MAX_ACCURACY_M = 30;
/**
 * A fix older than this is stale. The foreground watch delivers one about
 * every second while navigating, so 10 s means GPS has stopped reporting.
 */
export const NAV_FIX_MAX_AGE_MS = 10_000;
/** Off route means farther than this from the route line. */
export const OFF_ROUTE_M = 50;
/** ...for this many consecutive good fixes... */
export const OFF_ROUTE_FIXES = 3;
/** ...or for this long. */
export const OFF_ROUTE_MS = 10_000;
/** At most one reroute this often. */
export const REROUTE_MIN_INTERVAL_MS = 15_000;
/** Voice prompt distances before a maneuver. */
export const VOICE_FAR_M = 300;
export const VOICE_NEAR_M = 50;
/** Arrival nudge radius around the pickup or drop-off. */
export const NUDGE_RADIUS_M = 75;
/** A fix stamped further ahead of the phone clock than this is not trusted (as the server's FUTURE_FIX_SKEW_MS). */
export const NAV_FIX_FUTURE_SKEW_MS = 30_000;
/**
 * The snap may move forward along the route at most this fast, plus the fix
 * accuracy and a margin (review I2).
 */
export const NAV_MAX_SPEED_MPS = 40;
const SNAP_FORWARD_SLACK_M = 25;
/** A maneuver less than this far ahead counts as passed. */
const PASSED_M = 5;
/** How far the snap may slide back along the route (GPS jitter). */
const SNAP_BACKTRACK_M = 30;

// ── Geometry ─────────────────────────────────────────────────────────────────

const EARTH_R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function distanceM(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, 0-360 degrees clockwise from north. */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Decodes an encoded polyline at precision 6 (OSRM `geometries=polyline6`). */
export function decodePolyline6(encoded: string): LatLon[] {
  const points: LatLon[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const next = (): number | null => {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      if (index >= encoded.length) return null;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    const dLat = next();
    const dLon = next();
    if (dLat === null || dLon === null) break; // truncated input: keep what decoded
    lat += dLat;
    lon += dLon;
    points.push({ lat: lat / 1e6, lon: lon / 1e6 });
  }
  return points;
}

/** Fresh (at most 10 s old) and accurate to 30 m or better. */
export function isGoodFix(fix: NavFix | null | undefined, nowMs: number): fix is NavFix {
  if (!fix) return false;
  if (fix.accuracyM === null || !Number.isFinite(fix.accuracyM)) return false;
  if (fix.accuracyM > NAV_FIX_MAX_ACCURACY_M) return false;
  if (fix.atMs - nowMs > NAV_FIX_FUTURE_SKEW_MS) return false;
  return nowMs - fix.atMs <= NAV_FIX_MAX_AGE_MS;
}

// ── Route preparation and progress ───────────────────────────────────────────

export interface PreparedRoute {
  route: NavRouteInput;
  points: LatLon[];
  /** Distance along the line at each point. */
  cumM: number[];
  totalM: number;
  /** Distance along the line of each step's maneuver. */
  maneuverAlongM: number[];
}

/**
 * Decodes the geometry once per route and places each maneuver along it.
 * OSRM's step distance is the distance driven after that maneuver, so step
 * i's maneuver sits at the sum of the earlier steps' distances, scaled to the
 * decoded line's length.
 */
export function prepareRoute(route: NavRouteInput): PreparedRoute {
  const points = decodePolyline6(route.polyline);
  const cumM: number[] = [];
  let total = 0;
  points.forEach((p, i) => {
    if (i > 0) total += distanceM(points[i - 1]!, p);
    cumM.push(total);
  });
  const stepSum = route.steps.reduce((s, st) => s + Math.max(0, st.distanceM), 0);
  const scale = stepSum > 0 && total > 0 ? total / stepSum : 1;
  const maneuverAlongM: number[] = [];
  let along = 0;
  for (const st of route.steps) {
    maneuverAlongM.push(Math.min(along * scale, total));
    along += Math.max(0, st.distanceM);
  }
  return { route, points, cumM, totalM: total, maneuverAlongM };
}

export interface NavProgress {
  /** Index of the next maneuver to show; null when the route has no steps. */
  stepIndex: number | null;
  distanceToManeuverM: number;
  remainingM: number;
  /** Distance from the fix to the route line. */
  offRouteM: number;
  /** Distance along the route of the snapped position. */
  alongM: number;
  snapped: LatLon;
  fixAtMs: number;
}

/**
 * Snaps a fix to the route. Only good fixes count (fresh, accuracy at most
 * 30 m); any other fix returns `prev` unchanged. The snap never slides more
 * than 30 m back along the route, and the step never goes back, so GPS
 * jitter at a corner cannot replay a maneuver.
 */
export function navProgress(
  prepared: PreparedRoute,
  fix: NavFix,
  nowMs: number,
  prev: NavProgress | null,
): NavProgress | null {
  if (!isGoodFix(fix, nowMs)) return prev;
  const { points, cumM, totalM, maneuverAlongM, route } = prepared;
  const here: LatLon = { lat: fix.lat, lon: fix.lon };

  if (points.length < 2) {
    // No usable geometry: show the straight-line distance only.
    const d = distanceM(here, route.destination);
    return {
      stepIndex: null,
      distanceToManeuverM: d,
      remainingM: d,
      offRouteM: 0,
      alongM: 0,
      snapped: here,
      fixAtMs: fix.atMs,
    };
  }

  const minAlong = prev ? prev.alongM - SNAP_BACKTRACK_M : -Infinity;
  // Forward bound (review I2): no farther along than plausible travel since
  // the previous good fix, so the far arm of a hairpin or an overlapping
  // stretch ahead is never taken for the near one.
  const dtS = prev ? Math.max(0, (fix.atMs - prev.fixAtMs) / 1000) : 0;
  const maxAlong = prev
    ? prev.alongM + NAV_MAX_SPEED_MPS * dtS + (fix.accuracyM ?? 0) + SNAP_FORWARD_SLACK_M
    : Infinity;
  // Local metres around the fix (equirectangular): exact enough for the
  // short segments of a road route.
  const kx = rad(1) * EARTH_R * Math.cos(rad(here.lat));
  const ky = rad(1) * EARTH_R;
  let best = { dist: Infinity, along: 0, point: points[0]! };
  for (let i = 0; i < points.length - 1; i++) {
    if (cumM[i + 1]! < minAlong || cumM[i]! > maxAlong) continue;
    const a = points[i]!;
    const b = points[i + 1]!;
    const ax = (a.lon - here.lon) * kx;
    const ay = (a.lat - here.lat) * ky;
    const bx = (b.lon - here.lon) * kx;
    const by = (b.lat - here.lat) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const segLen = cumM[i + 1]! - cumM[i]!;
    let along = cumM[i]! + t * segLen;
    if (along < minAlong) {
      // Clamp to the backtrack limit inside this segment.
      t = segLen > 0 ? (minAlong - cumM[i]!) / segLen : 0;
      along = minAlong;
    } else if (along > maxAlong) {
      // Clamp to the forward limit inside this segment.
      t = segLen > 0 ? (maxAlong - cumM[i]!) / segLen : 0;
      along = maxAlong;
    }
    const px = ax + t * dx;
    const py = ay + t * dy;
    const dist = Math.hypot(px, py);
    if (dist < best.dist) {
      best = {
        dist,
        along,
        point: { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) },
      };
    }
  }

  const alongM = Math.max(0, Math.min(totalM, best.along));
  const remainingM = Math.max(0, totalM - alongM);
  let stepIndex: number | null = null;
  let distanceToManeuverM = remainingM;
  if (route.steps.length > 0) {
    let next = route.steps.length - 1;
    for (let i = 0; i < maneuverAlongM.length; i++) {
      if (maneuverAlongM[i]! - alongM > PASSED_M) {
        next = i;
        break;
      }
    }
    if (prev && prev.stepIndex !== null) {
      // Off route, the snap is a guess: never advance a step from it.
      next = best.dist > OFF_ROUTE_M ? prev.stepIndex : Math.max(next, prev.stepIndex);
    }
    stepIndex = next;
    distanceToManeuverM = Math.max(0, maneuverAlongM[next]! - alongM);
  }
  return {
    stepIndex,
    distanceToManeuverM,
    remainingM,
    offRouteM: best.dist,
    alongM,
    snapped: best.point,
    fixAtMs: fix.atMs,
  };
}

/** Direction of travel along the route at a position (for heading-up). */
export function routeBearingAt(prepared: PreparedRoute, alongM: number): number | null {
  const { points, cumM } = prepared;
  if (points.length < 2) return null;
  for (let i = 0; i < points.length - 1; i++) {
    if (cumM[i + 1]! >= alongM && cumM[i + 1]! > cumM[i]!) return bearingDeg(points[i]!, points[i + 1]!);
  }
  return bearingDeg(points[points.length - 2]!, points[points.length - 1]!);
}

// ── Voice prompts (when; the words are in navigation-phrases.ts) ─────────────

export type VoicePromptKind = "start" | "far" | "near" | "arrive";

export interface VoicePromptOut {
  kind: VoicePromptKind;
  stepIndex: number | null;
  distanceM: number;
}

export interface VoiceState {
  /** The route the `spoken` keys belong to; a reroute starts a fresh set. */
  routeKey: string | null;
  /** The leg whose start was announced: a reroute never repeats it. */
  startedLeg: NavLeg | null;
  /** The leg whose arrival was announced (by a prompt or the nudge). */
  arrivedLeg: NavLeg | null;
  spoken: string[];
}

export const INITIAL_VOICE_STATE: VoiceState = {
  routeKey: null,
  startedLeg: null,
  arrivedLeg: null,
  spoken: [],
};

/**
 * Straight-on steps (continue, new name, notification) and the depart are
 * not worth a 300 m warning; their instruction still plays at 50 m.
 */
function farWorthy(step: NavStepInput): boolean {
  const { type, modifier } = step.maneuver;
  if (type === "depart") return false;
  const straight = modifier === null || modifier === "straight";
  if (straight && (type === "continue" || type === "new name" || type === "notification")) return false;
  return true;
}

/**
 * The prompt to speak for this progress, if any. Each prompt is spoken once
 * per step of a route: the start once per leg, then about 300 m before a
 * maneuver and about 50 m before it; at the last (arrive) step the 50 m
 * prompt is the arrival. Feed it only new progress from good fixes.
 */
export function voicePrompt(
  prev: VoiceState,
  next: { routeKey: string; leg: NavLeg; progress: NavProgress; steps: NavStepInput[] },
): { state: VoiceState; prompt: VoicePromptOut | null } {
  let state: VoiceState =
    prev.routeKey === next.routeKey ? prev : { ...prev, routeKey: next.routeKey, spoken: [] };
  if (state.startedLeg !== next.leg) {
    state = { ...state, startedLeg: next.leg, arrivedLeg: null, spoken: [] };
    return { state, prompt: { kind: "start", stepIndex: next.steps.length ? 0 : null, distanceM: 0 } };
  }
  const i = next.progress.stepIndex;
  if (i === null) return { state, prompt: null };
  const step = next.steps[i];
  if (!step) return { state, prompt: null };
  const d = next.progress.distanceToManeuverM;
  const isArrive = step.maneuver.type === "arrive";
  const has = (k: string) => state.spoken.includes(k);
  const add = (...k: string[]) => ({ ...state, spoken: [...state.spoken, ...k] });

  if (d <= VOICE_NEAR_M) {
    if (has(`near:${i}`)) return { state, prompt: null };
    if (isArrive) {
      if (state.arrivedLeg === next.leg) return { state: add(`near:${i}`, `far:${i}`), prompt: null };
      return {
        state: { ...add(`near:${i}`, `far:${i}`), arrivedLeg: next.leg },
        prompt: { kind: "arrive", stepIndex: i, distanceM: d },
      };
    }
    return { state: add(`near:${i}`, `far:${i}`), prompt: { kind: "near", stepIndex: i, distanceM: d } };
  }
  if (d <= VOICE_FAR_M) {
    if (has(`far:${i}`)) return { state, prompt: null };
    if (!farWorthy(step) || (isArrive && state.arrivedLeg === next.leg)) {
      return { state: add(`far:${i}`), prompt: null };
    }
    return { state: add(`far:${i}`), prompt: { kind: "far", stepIndex: i, distanceM: d } };
  }
  return { state, prompt: null };
}

/** The arrival nudge spoke for this leg: the arrive prompt stays silent. */
export function markArrivalAnnounced(state: VoiceState, leg: NavLeg): VoiceState {
  return { ...state, arrivedLeg: leg };
}

// ── Reroute ──────────────────────────────────────────────────────────────────

export interface RerouteState {
  consecutiveOff: number;
  /** When the first good off-route fix of this stretch came in. */
  offSinceMs: number | null;
  lastRerouteAtMs: number | null;
  inFlight: boolean;
}

export const INITIAL_REROUTE_STATE: RerouteState = {
  consecutiveOff: 0,
  offSinceMs: null,
  lastRerouteAtMs: null,
  inFlight: false,
};

/**
 * Off route means more than 50 m from the line for 3 consecutive good fixes,
 * or for 10 s. `fix` is null for a fix that was not good: it neither counts
 * nor resets, but the 10 s clock still runs. A reroute is single-flight and
 * at most one every 15 s. Offline, it reports `waitingForSignal` instead.
 */
export function shouldReroute(
  state: RerouteState,
  fix: { offRouteM: number } | null,
  nowMs: number,
  ctx: { online: boolean },
): { state: RerouteState; reroute: boolean; offRoute: boolean; waitingForSignal: boolean } {
  let s = state;
  if (fix) {
    if (fix.offRouteM > OFF_ROUTE_M) {
      s = { ...s, consecutiveOff: s.consecutiveOff + 1, offSinceMs: s.offSinceMs ?? nowMs };
    } else {
      s = { ...s, consecutiveOff: 0, offSinceMs: null };
    }
  }
  const offRoute =
    s.consecutiveOff >= OFF_ROUTE_FIXES || (s.offSinceMs !== null && nowMs - s.offSinceMs >= OFF_ROUTE_MS);
  if (!offRoute) return { state: s, reroute: false, offRoute: false, waitingForSignal: false };
  if (!ctx.online) return { state: s, reroute: false, offRoute: true, waitingForSignal: true };
  if (s.inFlight) return { state: s, reroute: false, offRoute: true, waitingForSignal: false };
  if (s.lastRerouteAtMs !== null && nowMs - s.lastRerouteAtMs < REROUTE_MIN_INTERVAL_MS) {
    return { state: s, reroute: false, offRoute: true, waitingForSignal: false };
  }
  return {
    state: { ...s, inFlight: true, lastRerouteAtMs: nowMs },
    reroute: true,
    offRoute: true,
    waitingForSignal: false,
  };
}

/** The reroute request ended. A new route resets the off-route count. */
export function rerouteFinished(state: RerouteState, outcome: { newRoute: boolean }): RerouteState {
  if (outcome.newRoute) return { ...state, inFlight: false, consecutiveOff: 0, offSinceMs: null };
  return { ...state, inFlight: false };
}

// ── Arrival nudge ────────────────────────────────────────────────────────────

export type NudgeKind = "pickup" | "dropoff";

export interface NudgeState {
  nudged: NudgeKind[];
}

export const INITIAL_NUDGE_STATE: NudgeState = { nudged: [] };

/**
 * "You're at the pickup" within 75 m of the pickup while the trip is
 * accepted, and "...at the drop-off" while it is in progress. Once per
 * phase, and only from a good fix. It changes no state (rule 13): the screen
 * shows a button the driver must tap.
 */
export function shouldNudge(
  state: NudgeState,
  input: { status: string | undefined; fix: NavFix | null; pickup: LatLon; dropoff: LatLon; nowMs: number },
): { state: NudgeState; nudge: NudgeKind | null } {
  const kind: NudgeKind | null =
    input.status === "accepted" ? "pickup" : input.status === "in_progress" ? "dropoff" : null;
  if (!kind || state.nudged.includes(kind)) return { state, nudge: null };
  if (!isGoodFix(input.fix, input.nowMs)) return { state, nudge: null };
  const target = kind === "pickup" ? input.pickup : input.dropoff;
  if (distanceM(input.fix, target) > NUDGE_RADIUS_M) return { state, nudge: null };
  return { state: { nudged: [...state.nudged, kind] }, nudge: kind };
}

// ── Trip phase and route errors ──────────────────────────────────────────────

export type NavPhase =
  | { kind: "loading" }
  | { kind: "navigate"; leg: NavLeg }
  | { kind: "at_pickup" }
  /** The passenger is being asked about the new fare: nowhere to drive yet. */
  | { kind: "wait_fare" }
  | { kind: "cancelled" }
  | { kind: "close" };

/**
 * What the screen does for a trip status fetched this session (rule 16):
 * accepted navigates to the pickup, in_progress to the drop-off. Arrived
 * stops guidance at the pickup; cancelled stops with the cancel notice; any
 * other status closes the screen.
 */
export function navigationPhase(status: string | undefined, fareWaiting = false): NavPhase {
  if (fareWaiting && (status === "accepted" || status === "arrived")) return { kind: "wait_fare" };
  switch (status) {
    case undefined:
      return { kind: "loading" };
    case "accepted":
      return { kind: "navigate", leg: "to_pickup" };
    case "in_progress":
      return { kind: "navigate", leg: "to_dropoff" };
    case "arrived":
      return { kind: "at_pickup" };
    case "cancelled":
      return { kind: "cancelled" };
    default:
      return { kind: "close" };
  }
}

export type RouteErrorKind =
  | { kind: "unavailable" }
  | { kind: "rate_limited"; retryAfterMs: number }
  | { kind: "waiting_gps" }
  | { kind: "not_navigable" }
  | { kind: "not_found" }
  | { kind: "network" }
  | { kind: "other" };

/** Retry delay after a 429 without a usable Retry-After. */
export const RATE_LIMIT_RETRY_MS = 15_000;

/**
 * Maps a failed route request to what the app does:
 * - 503 NAV_UNAVAILABLE: say so at once ("Route not loading");
 * - 429: keep the current route and retry after Retry-After;
 * - 409 DRIVER_LOCATION_REQUIRED: wait for GPS;
 * - 409 TRIP_NOT_NAVIGABLE and 404: close the screen.
 */
export function classifyRouteError(error: unknown): RouteErrorKind {
  const e = error as { status?: unknown; data?: unknown; headers?: { get?: (n: string) => string | null } } | null;
  const status = typeof e?.status === "number" ? e.status : null;
  if (status === null) {
    if (error instanceof Error && (error.name === "TypeError" || error.name === "AbortError" || error.name === "TimeoutError")) {
      return { kind: "network" };
    }
    return { kind: "other" };
  }
  const data = (e?.data && typeof e.data === "object" ? e.data : {}) as { code?: unknown };
  const code = typeof data.code === "string" ? data.code : null;
  if (status === 503 && code === "NAV_UNAVAILABLE") return { kind: "unavailable" };
  if (status === 429) {
    const header = typeof e?.headers?.get === "function" ? e.headers.get("Retry-After") : null;
    const seconds = header !== null ? Number(header) : NaN;
    return {
      kind: "rate_limited",
      retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 120) * 1000 : RATE_LIMIT_RETRY_MS,
    };
  }
  if (status === 409 && code === "DRIVER_LOCATION_REQUIRED") return { kind: "waiting_gps" };
  if (status === 409) return { kind: "not_navigable" };
  if (status === 404) return { kind: "not_found" };
  return { kind: "other" };
}

/** Consecutive failed route fetches (while online) before the driver is told. */
export const SHOW_FAILURE_AFTER = 3;

/**
 * Whether to tell the driver that the route does not load (review I1).
 * The coded 503 does at once. Any other failure while online (a 5xx, a
 * network error, a non-JSON body, a 400) counts, and the third in a row
 * shows it. A 429 or a GPS wait neither counts nor shows it, and neither
 * does a failure while the phone has no signal: that has its own words. A
 * success resets the count.
 */
export function routeFailureStep(
  count: number,
  outcome: RouteErrorKind["kind"] | "success",
  ctx: { online: boolean },
): { count: number; showFailure: boolean } {
  switch (outcome) {
    case "success":
      return { count: 0, showFailure: false };
    case "unavailable":
      return { count: count + 1, showFailure: true };
    case "network":
    case "other": {
      if (!ctx.online) return { count, showFailure: false };
      const next = count + 1;
      return { count: next, showFailure: next >= SHOW_FAILURE_AFTER };
    }
    default:
      // rate_limited, waiting_gps, not_navigable, not_found
      return { count, showFailure: false };
  }
}

/** How often a route that does not load is asked for again. */
export const ROUTE_RETRY_MS = 30_000;
const FIRST_RETRIES_MS = 10_000;
const WAITING_GPS_RETRY_MS = 5_000;

/** The wait after a failed route request. `shown`: the driver was told already. */
export function routeRetryMs(failure: RouteErrorKind, shown: boolean): number {
  if (failure.kind === "rate_limited") return failure.retryAfterMs;
  if (shown) return ROUTE_RETRY_MS;
  return failure.kind === "waiting_gps" ? WAITING_GPS_RETRY_MS : FIRST_RETRIES_MS;
}

/**
 * When to ask for a missing route: 0 is now, a number is after that many ms,
 * null is when the signal or the screen is back. A route that does not load is
 * asked for only while the driver sees the screen. `notBeforeMs` is the end of
 * the server's Retry-After.
 */
export function routeFetchDelayMs(input: {
  online: boolean;
  visible: boolean;
  failed: boolean;
  notBeforeMs: number;
  nowMs: number;
}): number | null {
  if (!input.online || (input.failed && !input.visible)) return null;
  return Math.max(0, input.notBeforeMs - input.nowMs);
}

/** No road to follow, and none on its way: the card with distance and direction shows. */
export function routeProblemShown(input: {
  navigating: boolean;
  /** A route for this leg is on screen; it goes on without signal. */
  hasRoute: boolean;
  offRoute: boolean;
  offline: boolean;
  failed: boolean;
}): boolean {
  const needsRoute = input.navigating && (!input.hasRoute || input.offRoute);
  return needsRoute && (input.offline || input.failed);
}

/**
 * Near the place the arrival card is the one message. It stays up once it came,
 * so who drove past the place gets the direction and "Try again" instead, until
 * the vehicle is at the place again. `before` is the last answer: with the same
 * distance both ways the cards take turns at every wobble of the GPS.
 */
export function arrivalCardOnly(arrivalCard: boolean, awayM: number | undefined, before: boolean): boolean {
  return arrivalCard && (awayM === undefined || awayM <= (before ? 2 : 1) * NUDGE_RADIUS_M);
}

// ── Display helpers ──────────────────────────────────────────────────────────

/** "200 m", "1.2 km", "12 km": the same wording as the server's instructions. */
export function formatDistance(meters: number): string {
  const m = Math.max(0, meters);
  const tens = Math.round(m / 10) * 10;
  if (tens < 1000) return `${tens} m`;
  const km = m / 1000;
  if (km >= 10) return `${Math.round(km)} km`;
  return `${Number(km.toFixed(1))} km`;
}

/** The foot of the navigation page: its text may go on a second line before the dot, never inside "1.4 km" or "4 min". */
export function breakAtDot(text: string): string {
  return text.replace(/ (?!·)/g, "\u00a0");
}

/**
 * What that text needs beside the buttons, in dp at text size 1, so that
 * "straight line to drop-off" takes two lines at most. With less room the
 * buttons go under it.
 */
export const FOOT_TEXT_WIDTH = 84;

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"] as const;
export type Compass = (typeof COMPASS)[number];

export function compassOf(bearing: number): Compass {
  return COMPASS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]!;
}

/** "north-west": the direction as written on screen. */
export function compassText(c: Compass): string {
  return c.replace(/^(north|south)(east|west)$/, "$1-$2");
}

export interface StraightWay {
  distanceM: number;
  compass: Compass;
}

/** Straight-line distance and direction, shown while there is no route. */
export function directionTo(from: LatLon, to: LatLon): StraightWay {
  return { distanceM: distanceM(from, to), compass: compassOf(bearingDeg(from, to)) };
}

const wayText = (way: StraightWay) => `${formatDistance(way.distanceM)} ${compassText(way.compass)}`;

/** The words of components/RouteNotLoadingCard.tsx. `straight` is null without a GPS position. */
export function routeProblemText(input: {
  place: "pickup" | "dropoff";
  straight: StraightWay | null;
  offline: boolean;
}): { title: string; line: string } {
  const { place, straight, offline } = input;
  const where = straight ? `${place === "pickup" ? "Pickup" : "Drop-off"} is ${wayText(straight)}` : null;
  if (!offline) return { title: "Route not loading", line: where ?? "Waiting for your location…" };
  const later = "The route loads when signal is back.";
  return { title: "No signal", line: where ? `${where}. ${later}` : later };
}

/** Where a place the passenger shared is from the driver; null without a GPS position. */
export function sharedPlaceText(driver: LatLon | null, point: LatLon): string | null {
  if (!driver) return null;
  const way = directionTo(driver, point);
  return way.distanceM < 15 ? "You're there" : `${wayText(way)} of you`;
}

/** The Feather icon for a maneuver arrow. */
export function maneuverIcon(
  maneuver: { type: string; modifier: string | null } | null | undefined,
):
  | "corner-up-left"
  | "corner-up-right"
  | "arrow-up-left"
  | "arrow-up-right"
  | "arrow-up"
  | "rotate-ccw"
  | "refresh-cw"
  | "flag"
  | "navigation"
  | "map-pin" {
  if (!maneuver) return "map-pin";
  const { type, modifier } = maneuver;
  if (type === "arrive") return "flag";
  if (type === "depart") return "navigation";
  if (modifier === "uturn") return "rotate-ccw";
  if (type === "roundabout" || type === "rotary" || type === "roundabout turn") return "refresh-cw";
  switch (modifier) {
    case "left":
    case "sharp left":
      return "corner-up-left";
    case "right":
    case "sharp right":
      return "corner-up-right";
    case "slight left":
      return "arrow-up-left";
    case "slight right":
      return "arrow-up-right";
    default:
      return "arrow-up";
  }
}

/** ETA in seconds for the remaining distance, at the route's average speed. */
export function remainingSeconds(route: { distanceM: number; durationS: number }, remainingM: number): number {
  if (route.distanceM <= 0) return 0;
  return Math.max(0, (route.durationS * remainingM) / route.distanceM);
}

/** Trip statuses a cold-start resume may reopen navigation for. */
export const RESUMABLE_STATUSES = ["accepted", "arrived", "in_progress"] as const;

/**
 * What a cold-start resume does with its marker after fetching the trip
 * (review I5, round 2). The marker is forgotten only when the trip is
 * definitely gone for this driver: a 404 or 403, a status that is not
 * resumable, or another driver. A network error, timeout, 5xx or any other
 * failure keeps it (its 12 h expiry still applies), and nothing opens.
 */
export function resumeDecision(
  result:
    | { ok: true; trip: { status: string; driverId?: string | null } | null | undefined }
    | { ok: false; error: unknown },
  userId: string,
): "resume" | "forget" | "keep" {
  if (!result.ok) {
    const status = (result.error as { status?: unknown } | null)?.status;
    return status === 404 || status === 403 ? "forget" : "keep";
  }
  const trip = result.trip;
  if (!trip) return "forget";
  if (trip.driverId !== userId) return "forget";
  return (RESUMABLE_STATUSES as readonly string[]).includes(trip.status) ? "resume" : "forget";
}

/**
 * Whether a change of notification text alone should restart the running
 * location task: only while the app is in the foreground (review I4). In
 * the background the old text stays until the next foreground; a mode
 * change (precise or cadence) still restarts by its own rules.
 */
export function noticeRestartWanted(state: {
  running: boolean;
  startedLeg: NavLeg | null;
  desiredLeg: NavLeg | null;
  appActive: boolean;
}): boolean {
  return state.running && state.appActive && state.startedLeg !== state.desiredLeg;
}

/**
 * The location foreground-service notification while navigating. Tapping
 * it brings MOVE back, which returns to the navigation screen.
 */
export function navigationNotice(leg: NavLeg): { title: string; body: string } {
  return {
    title: `MOVE: Navigating to ${leg === "to_pickup" ? "pickup" : "drop-off"} — tap to return`,
    body: "Sharing your location with your passenger.",
  };
}
