import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FOOT_TEXT_WIDTH,
  INITIAL_NUDGE_STATE,
  INITIAL_REROUTE_STATE,
  INITIAL_VOICE_STATE,
  NAV_FIX_MAX_AGE_MS,
  REROUTE_MIN_INTERVAL_MS,
  SHOW_FAILURE_AFTER,
  routeFailureStep,
  breakAtDot,
  noticeRestartWanted,
  resumeDecision,
  classifyRouteError,
  decodePolyline6,
  directionTo,
  distanceM,
  formatDistance,
  isGoodFix,
  maneuverIcon,
  markArrivalAnnounced,
  navProgress,
  navigationNotice,
  navigationPhase,
  prepareRoute,
  rerouteFinished,
  shouldNudge,
  shouldReroute,
  voicePrompt,
  type LatLon,
  type NavFix,
  type NavProgress,
  type NavRouteInput,
  type NavStepInput,
  type RerouteState,
  type VoiceState,
} from "./navigation";

// ── Fixture: 600 m north from A to B, a right turn, 400 m east to C ──────────

const M_PER_DEG_LAT = 111_195;
const A: LatLon = { lat: 18.0, lon: 121.0 };
const north = (p: LatLon, m: number): LatLon => ({ lat: p.lat + m / M_PER_DEG_LAT, lon: p.lon });
const east = (p: LatLon, m: number): LatLon => ({
  lat: p.lat,
  lon: p.lon + m / (M_PER_DEG_LAT * Math.cos((p.lat * Math.PI) / 180)),
});
const B = north(A, 600);
const C = east(B, 400);

/** Google polyline encoding at precision 6 (the inverse of decodePolyline6). */
function encodePolyline6(points: LatLon[]): string {
  let out = "";
  let pLat = 0;
  let pLon = 0;
  const enc = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = "";
    while (n >= 0x20) {
      s += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    return s + String.fromCharCode(n + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * 1e6);
    const lon = Math.round(p.lon * 1e6);
    out += enc(lat - pLat) + enc(lon - pLon);
    pLat = lat;
    pLon = lon;
  }
  return out;
}

function step(
  type: string,
  modifier: string | null,
  location: LatLon,
  dist: number,
  extra: Partial<NavStepInput> = {},
): NavStepInput {
  return {
    maneuver: { type, modifier, location, bearingAfter: null, exit: null },
    distanceM: dist,
    durationS: dist / 8,
    name: "",
    ref: null,
    instruction: `${type} ${modifier ?? ""}`.trim(),
    ...extra,
  };
}

const ROUTE: NavRouteInput = {
  leg: "to_pickup",
  destination: { ...C, address: "Pickup" },
  distanceM: 1000,
  durationS: 125,
  polyline: encodePolyline6([A, B, C]),
  steps: [
    step("depart", null, A, 600, { instruction: "Head north" }),
    step("turn", "right", B, 400, { instruction: "Turn right" }),
    step("arrive", null, C, 0, { instruction: "You have arrived at the pickup" }),
  ],
};

const NOW = 1_000_000;
const fix = (p: LatLon, extra: Partial<NavFix> = {}): NavFix => ({
  lat: p.lat,
  lon: p.lon,
  accuracyM: 8,
  atMs: NOW,
  ...extra,
});

const near = (actual: number, expected: number, tol = 3) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${actual} not within ${tol} of ${expected}`);

// ── Geometry ─────────────────────────────────────────────────────────────────

test("decodePolyline6 decodes precision-6 polylines", () => {
  // Google's documented example, read at precision 6 (values / 10).
  const pts = decodePolyline6("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
  assert.equal(pts.length, 3);
  near(pts[0]!.lat * 1e6, 3_850_000, 0.5);
  near(pts[0]!.lon * 1e6, -12_020_000, 0.5);
  near(pts[2]!.lat * 1e6, 4_325_200, 0.5);
  near(pts[2]!.lon * 1e6, -12_645_300, 0.5);
  assert.deepEqual(decodePolyline6(""), []);
});

test("decodePolyline6 round-trips the fixture", () => {
  const pts = decodePolyline6(ROUTE.polyline);
  assert.equal(pts.length, 3);
  near(distanceM(pts[0]!, A), 0, 0.5);
  near(distanceM(pts[2]!, C), 0, 0.5);
  near(distanceM(A, B), 600, 1);
  near(distanceM(B, C), 400, 1);
});

test("isGoodFix: fresh and accuracy at most 30 m", () => {
  assert.equal(isGoodFix(fix(A), NOW), true);
  assert.equal(isGoodFix(fix(A, { accuracyM: 30 }), NOW), true);
  assert.equal(isGoodFix(fix(A, { accuracyM: 31 }), NOW), false);
  assert.equal(isGoodFix(fix(A, { accuracyM: null }), NOW), false);
  assert.equal(isGoodFix(fix(A, { atMs: NOW - NAV_FIX_MAX_AGE_MS }), NOW), true);
  assert.equal(isGoodFix(fix(A, { atMs: NOW - NAV_FIX_MAX_AGE_MS - 1 }), NOW), false);
  assert.equal(isGoodFix(null, NOW), false);
});

// ── navProgress ──────────────────────────────────────────────────────────────

test("navProgress snaps an on-route fix and points at the next maneuver", () => {
  const prepared = prepareRoute(ROUTE);
  const p = navProgress(prepared, fix(north(A, 100)), NOW, null)!;
  assert.equal(p.stepIndex, 1);
  near(p.distanceToManeuverM, 500);
  near(p.remainingM, 900);
  near(p.offRouteM, 0, 0.5);
});

test("navProgress measures the distance off the route", () => {
  const prepared = prepareRoute(ROUTE);
  const p = navProgress(prepared, fix(east(north(A, 300), 30)), NOW, null)!;
  near(p.offRouteM, 30, 1);
  near(p.alongM, 300, 2);
  near(p.remainingM, 700, 2);
});

test("navProgress advances the step after the maneuver", () => {
  const prepared = prepareRoute(ROUTE);
  const p = navProgress(prepared, fix(east(B, 100)), NOW, null)!;
  assert.equal(p.stepIndex, 2);
  near(p.distanceToManeuverM, 300);
  near(p.remainingM, 300);
});

test("navProgress at the end of the route points at the arrive step with 0 m", () => {
  const prepared = prepareRoute(ROUTE);
  const p = navProgress(prepared, fix(east(C, 20)), NOW, null)!;
  assert.equal(p.stepIndex, 2);
  near(p.distanceToManeuverM, 0, 0.5);
  near(p.remainingM, 0, 0.5);
  near(p.offRouteM, 20, 1);
});

test("navProgress keeps the previous state for a poor or stale fix", () => {
  const prepared = prepareRoute(ROUTE);
  const prev = navProgress(prepared, fix(north(A, 100)), NOW, null)!;
  assert.equal(navProgress(prepared, fix(north(A, 400), { accuracyM: 45 }), NOW, prev), prev);
  assert.equal(
    navProgress(prepared, fix(north(A, 400), { atMs: NOW - NAV_FIX_MAX_AGE_MS - 1 }), NOW, prev),
    prev,
  );
  assert.equal(navProgress(prepared, fix(north(A, 400), { accuracyM: 45 }), NOW, null), null);
});

test("navProgress never steps back to an earlier maneuver", () => {
  const prepared = prepareRoute(ROUTE);
  const after = navProgress(prepared, fix(east(B, 50)), NOW, null)!;
  assert.equal(after.stepIndex, 2);
  // GPS drifts back before the corner: the step and the snap stay put.
  const drift = navProgress(prepared, fix(north(A, 590)), NOW + 1000, after)!;
  assert.equal(drift.stepIndex, 2);
  assert.ok(drift.alongM >= after.alongM - 30);
});

test("navProgress with no steps reports only the remaining distance", () => {
  const prepared = prepareRoute({ ...ROUTE, steps: [] });
  const p = navProgress(prepared, fix(north(A, 100)), NOW, null)!;
  assert.equal(p.stepIndex, null);
  near(p.remainingM, 900);
  near(p.distanceToManeuverM, 900);
});

test("navProgress with no geometry falls back to the straight line to the destination", () => {
  const prepared = prepareRoute({ ...ROUTE, polyline: "", steps: [] });
  const p = navProgress(prepared, fix(B), NOW, null)!;
  assert.equal(p.stepIndex, null);
  near(p.remainingM, 400, 1);
  assert.equal(p.offRouteM, 0);
});

// ── voicePrompt ──────────────────────────────────────────────────────────────

function progressAt(stepIndex: number | null, distanceToManeuverM: number): NavProgress {
  return {
    stepIndex,
    distanceToManeuverM,
    remainingM: 1000,
    offRouteM: 0,
    alongM: 0,
    snapped: A,
    fixAtMs: NOW,
  };
}

function speak(state: VoiceState, stepIndex: number | null, d: number, routeKey = "r1", leg = "to_pickup" as const) {
  return voicePrompt(state, { routeKey, leg, progress: progressAt(stepIndex, d), steps: ROUTE.steps });
}

test("voicePrompt: start, then 300 m and 50 m prompts, each spoken once", () => {
  let s = INITIAL_VOICE_STATE;
  let r = speak(s, 1, 500);
  assert.equal(r.prompt?.kind, "start");
  s = r.state;
  r = speak(s, 1, 500);
  assert.equal(r.prompt, null);
  s = r.state;
  r = speak(s, 1, 290);
  assert.deepEqual(r.prompt, { kind: "far", stepIndex: 1, distanceM: 290 });
  s = r.state;
  r = speak(s, 1, 250);
  assert.equal(r.prompt, null, "the 300 m prompt is not repeated");
  s = r.state;
  r = speak(s, 1, 45);
  assert.deepEqual(r.prompt, { kind: "near", stepIndex: 1, distanceM: 45 });
  s = r.state;
  r = speak(s, 1, 20);
  assert.equal(r.prompt, null, "the 50 m prompt is not repeated");
  s = r.state;
  // The arrive step: a 300 m prompt, then the arrival.
  r = speak(s, 2, 280);
  assert.equal(r.prompt?.kind, "far");
  s = r.state;
  r = speak(s, 2, 10);
  assert.deepEqual(r.prompt, { kind: "arrive", stepIndex: 2, distanceM: 10 });
  s = r.state;
  assert.equal(speak(s, 2, 5).prompt, null);
});

test("voicePrompt: a maneuver first seen inside 50 m gets only the near prompt", () => {
  let s = speak(INITIAL_VOICE_STATE, 1, 500).state;
  const r = speak(s, 1, 40);
  assert.equal(r.prompt?.kind, "near");
  s = r.state;
  assert.equal(speak(s, 1, 30).prompt, null);
});

test("voicePrompt: no 300 m prompt for a straight continue, but the near prompt plays", () => {
  const steps = [
    step("depart", null, A, 600),
    step("continue", "straight", B, 400),
    step("arrive", null, C, 0),
  ];
  let s = voicePrompt(INITIAL_VOICE_STATE, { routeKey: "r", leg: "to_pickup", progress: progressAt(1, 500), steps }).state;
  const far = voicePrompt(s, { routeKey: "r", leg: "to_pickup", progress: progressAt(1, 200), steps });
  assert.equal(far.prompt, null);
  s = far.state;
  const near50 = voicePrompt(s, { routeKey: "r", leg: "to_pickup", progress: progressAt(1, 30), steps });
  assert.equal(near50.prompt?.kind, "near");
});

test("voicePrompt: a reroute does not repeat the start, a new leg does", () => {
  let s = speak(INITIAL_VOICE_STATE, 1, 500, "r1").state;
  s = speak(s, 1, 200, "r1").state; // far spoken on r1
  const rerouted = speak(s, 1, 200, "r2");
  assert.equal(rerouted.prompt?.kind, "far", "new route: its steps are new");
  const newLeg = voicePrompt(rerouted.state, {
    routeKey: "r3",
    leg: "to_dropoff",
    progress: progressAt(1, 900),
    steps: ROUTE.steps,
  });
  assert.equal(newLeg.prompt?.kind, "start");
});

test("voicePrompt: no maneuver prompts without steps", () => {
  const s = speak(INITIAL_VOICE_STATE, null, 500).state;
  assert.equal(speak(s, null, 10).prompt, null);
});

test("voicePrompt: the arrival is not repeated once the nudge announced it", () => {
  let s = speak(INITIAL_VOICE_STATE, 2, 500).state;
  s = markArrivalAnnounced(s, "to_pickup");
  assert.equal(speak(s, 2, 10).prompt, null);
});

// ── shouldReroute ────────────────────────────────────────────────────────────

const ONLINE = { online: true };

test("shouldReroute: 3 consecutive good off-route fixes trigger a reroute", () => {
  let s: RerouteState = INITIAL_REROUTE_STATE;
  let r = shouldReroute(s, { offRouteM: 60 }, NOW, ONLINE);
  assert.equal(r.reroute, false);
  r = shouldReroute(r.state, { offRouteM: 70 }, NOW + 1000, ONLINE);
  assert.equal(r.reroute, false);
  r = shouldReroute(r.state, { offRouteM: 80 }, NOW + 2000, ONLINE);
  assert.equal(r.reroute, true);
  assert.equal(r.offRoute, true);
  assert.equal(r.state.inFlight, true);
  s = r.state;
  // Single-flight: nothing more while the reroute is in flight.
  assert.equal(shouldReroute(s, { offRouteM: 90 }, NOW + 3000, ONLINE).reroute, false);
});

test("shouldReroute: 50 m is still on route, and an on-route fix resets the count", () => {
  let r = shouldReroute(INITIAL_REROUTE_STATE, { offRouteM: 60 }, NOW, ONLINE);
  r = shouldReroute(r.state, { offRouteM: 60 }, NOW + 1000, ONLINE);
  r = shouldReroute(r.state, { offRouteM: 50 }, NOW + 2000, ONLINE);
  assert.equal(r.offRoute, false);
  r = shouldReroute(r.state, { offRouteM: 60 }, NOW + 3000, ONLINE);
  assert.equal(r.reroute, false);
});

test("shouldReroute: off route for 10 s triggers a reroute even without 3 good fixes", () => {
  let r = shouldReroute(INITIAL_REROUTE_STATE, { offRouteM: 60 }, NOW, ONLINE);
  // Poor fixes (null) neither count nor reset.
  r = shouldReroute(r.state, null, NOW + 5000, ONLINE);
  assert.equal(r.reroute, false);
  r = shouldReroute(r.state, null, NOW + 9999, ONLINE);
  assert.equal(r.reroute, false);
  r = shouldReroute(r.state, null, NOW + 10_000, ONLINE);
  assert.equal(r.reroute, true);
});

test("shouldReroute: at most one reroute every 15 s", () => {
  let r = shouldReroute(INITIAL_REROUTE_STATE, { offRouteM: 60 }, NOW, ONLINE);
  r = shouldReroute(r.state, { offRouteM: 60 }, NOW + 1000, ONLINE);
  r = shouldReroute(r.state, { offRouteM: 60 }, NOW + 2000, ONLINE);
  assert.equal(r.reroute, true);
  const rerouteAt = NOW + 2000;
  // The reroute failed (still off the old route).
  let s = rerouteFinished(r.state, { newRoute: false });
  for (let t = 1; t <= 3; t++) {
    r = shouldReroute(s, { offRouteM: 60 }, rerouteAt + t * 1000, ONLINE);
    s = r.state;
    assert.equal(r.reroute, false);
  }
  r = shouldReroute(s, { offRouteM: 60 }, rerouteAt + REROUTE_MIN_INTERVAL_MS - 1, ONLINE);
  assert.equal(r.reroute, false);
  r = shouldReroute(r.state, { offRouteM: 60 }, rerouteAt + REROUTE_MIN_INTERVAL_MS, ONLINE);
  assert.equal(r.reroute, true);
});

test("shouldReroute: a new route starts the off-route count afresh", () => {
  let r = shouldReroute(INITIAL_REROUTE_STATE, { offRouteM: 60 }, NOW, ONLINE);
  r = shouldReroute(r.state, { offRouteM: 60 }, NOW + 1000, ONLINE);
  r = shouldReroute(r.state, { offRouteM: 60 }, NOW + 2000, ONLINE);
  const s = rerouteFinished(r.state, { newRoute: true });
  assert.equal(s.consecutiveOff, 0);
  assert.equal(s.offSinceMs, null);
  assert.equal(s.inFlight, false);
  assert.equal(s.lastRerouteAtMs, NOW + 2000);
});

test("shouldReroute: offline it reports off route and waits for signal", () => {
  let r = shouldReroute(INITIAL_REROUTE_STATE, { offRouteM: 60 }, NOW, { online: false });
  r = shouldReroute(r.state, { offRouteM: 60 }, NOW + 1000, { online: false });
  r = shouldReroute(r.state, { offRouteM: 60 }, NOW + 2000, { online: false });
  assert.equal(r.offRoute, true);
  assert.equal(r.reroute, false);
  assert.equal(r.waitingForSignal, true);
  assert.equal(r.state.inFlight, false);
  // Signal returns: the next fix reroutes.
  r = shouldReroute(r.state, { offRouteM: 60 }, NOW + 3000, ONLINE);
  assert.equal(r.reroute, true);
  assert.equal(r.waitingForSignal, false);
});

// ── shouldNudge ──────────────────────────────────────────────────────────────

const PICKUP = A;
const DROPOFF = C;

test("shouldNudge: within 75 m of the pickup while accepted, once", () => {
  const input = { status: "accepted", pickup: PICKUP, dropoff: DROPOFF, nowMs: NOW };
  let r = shouldNudge(INITIAL_NUDGE_STATE, { ...input, fix: fix(north(A, 80)) });
  assert.equal(r.nudge, null);
  r = shouldNudge(r.state, { ...input, fix: fix(north(A, 70)) });
  assert.equal(r.nudge, "pickup");
  r = shouldNudge(r.state, { ...input, fix: fix(north(A, 10)) });
  assert.equal(r.nudge, null, "once per phase");
});

test("shouldNudge: at the drop-off while in progress, after the pickup nudge", () => {
  let r = shouldNudge(INITIAL_NUDGE_STATE, {
    status: "accepted",
    pickup: PICKUP,
    dropoff: DROPOFF,
    nowMs: NOW,
    fix: fix(A),
  });
  assert.equal(r.nudge, "pickup");
  r = shouldNudge(r.state, { status: "in_progress", pickup: PICKUP, dropoff: DROPOFF, nowMs: NOW, fix: fix(A) });
  assert.equal(r.nudge, null, "the pickup is not the drop-off");
  r = shouldNudge(r.state, {
    status: "in_progress",
    pickup: PICKUP,
    dropoff: DROPOFF,
    nowMs: NOW,
    fix: fix(east(C, 60)),
  });
  assert.equal(r.nudge, "dropoff");
});

test("shouldNudge: never from a stale or poor fix, nor outside accepted/in_progress", () => {
  const base = { pickup: PICKUP, dropoff: DROPOFF, nowMs: NOW };
  assert.equal(
    shouldNudge(INITIAL_NUDGE_STATE, { ...base, status: "accepted", fix: fix(A, { atMs: NOW - NAV_FIX_MAX_AGE_MS - 1 }) }).nudge,
    null,
  );
  assert.equal(shouldNudge(INITIAL_NUDGE_STATE, { ...base, status: "accepted", fix: fix(A, { accuracyM: 50 }) }).nudge, null);
  assert.equal(shouldNudge(INITIAL_NUDGE_STATE, { ...base, status: "accepted", fix: null }).nudge, null);
  assert.equal(shouldNudge(INITIAL_NUDGE_STATE, { ...base, status: "arrived", fix: fix(A) }).nudge, null);
  assert.equal(shouldNudge(INITIAL_NUDGE_STATE, { ...base, status: "matched", fix: fix(A) }).nudge, null);
});

// ── Phases, errors and display helpers ───────────────────────────────────────

test("navigationPhase follows the trip status fetched this session", () => {
  assert.deepEqual(navigationPhase(undefined), { kind: "loading" });
  assert.deepEqual(navigationPhase("accepted"), { kind: "navigate", leg: "to_pickup" });
  assert.deepEqual(navigationPhase("in_progress"), { kind: "navigate", leg: "to_dropoff" });
  assert.deepEqual(navigationPhase("arrived"), { kind: "at_pickup" });
  assert.deepEqual(navigationPhase("cancelled"), { kind: "cancelled" });
  for (const s of ["completed", "matched", "requested", "expired", "no_driver"]) {
    assert.deepEqual(navigationPhase(s), { kind: "close" }, s);
  }
});

const apiError = (status: number, data: unknown, retryAfter?: string) => ({
  status,
  data,
  headers: { get: (n: string) => (n.toLowerCase() === "retry-after" ? (retryAfter ?? null) : null) },
});

test("classifyRouteError maps each server answer to what the app does", () => {
  assert.deepEqual(classifyRouteError(apiError(503, { code: "NAV_UNAVAILABLE" })), { kind: "unavailable" });
  assert.deepEqual(classifyRouteError(apiError(429, { code: "NAV_RATE_LIMITED" }, "12")), {
    kind: "rate_limited",
    retryAfterMs: 12_000,
  });
  assert.deepEqual(classifyRouteError(apiError(429, null)), { kind: "rate_limited", retryAfterMs: 15_000 });
  assert.deepEqual(classifyRouteError(apiError(409, { code: "DRIVER_LOCATION_REQUIRED" })), { kind: "waiting_gps" });
  assert.deepEqual(classifyRouteError(apiError(409, { code: "TRIP_NOT_NAVIGABLE", status: "completed" })), {
    kind: "not_navigable",
  });
  assert.deepEqual(classifyRouteError(apiError(404, { error: "Trip not found" })), { kind: "not_found" });
  assert.deepEqual(classifyRouteError(apiError(400, { error: "outside" })), { kind: "other" });
  assert.deepEqual(classifyRouteError(new TypeError("Network request failed")), { kind: "network" });
  // A 502/500 that is not the coded 503 is a retryable failure, not the fallback.
  assert.deepEqual(classifyRouteError(apiError(500, null)), { kind: "other" });
});

test("directionTo gives the straight-line distance and compass direction", () => {
  const d = directionTo(A, B);
  near(d.distanceM, 600, 1);
  assert.equal(d.compass, "north");
  assert.equal(directionTo(B, C).compass, "east");
  assert.equal(directionTo(C, A).compass, "southwest");
});

test("formatDistance matches the server's wording", () => {
  assert.equal(formatDistance(4), "0 m");
  assert.equal(formatDistance(196), "200 m");
  assert.equal(formatDistance(1234), "1.2 km");
  assert.equal(formatDistance(12_400), "12 km");
});

test("the foot's distance goes to a second line only before the dot", () => {
  assert.equal(breakAtDot("1.4 km · 4 min"), "1.4\u00a0km ·\u00a04\u00a0min");
  assert.equal(breakAtDot("340 m"), "340\u00a0m");
  assert.equal(breakAtDot("--"), "--");
});

test("the foot is one row from 360 dp up to text size 1.3", () => {
  // Measured in dp at text size 1, in the app's font: the word "Trip", and the widest parts that stay whole.
  const trip = 31.6;
  const whole = { "straight line": 78.5, "to drop-off": 73.7, "Drop-off at": 74.6, "120 km": 69.3, "· 25 min": 77.3 };
  // The page without the foot's edges, the space between, and SOS, sound and Trip with theirs.
  const free = (width: number, text: number) => width - 2 * 15 - 8 - (52 + 8 + 48 + 8 + (48 + trip * text));
  const oneRow = (width: number, text: number) => free(width, text) >= FOOT_TEXT_WIDTH * text;
  for (const text of [1, 1.1, 1.3]) assert.ok(oneRow(360, text), String(text));
  assert.ok(oneRow(411, 1.3));
  // Large text on a small phone: the buttons go under it.
  assert.ok(!oneRow(360, 1.5));
  assert.ok(!oneRow(411, 2));
  for (const [words, width] of Object.entries(whole)) assert.ok(width <= FOOT_TEXT_WIDTH, words);
  // The owner's phone: "straight line to drop-off" on one line, as drawn.
  assert.ok(free(411, 1.1) > 171.5);
});

test("maneuverIcon picks an arrow for each maneuver", () => {
  const m = (type: string, modifier: string | null) => ({ type, modifier });
  assert.equal(maneuverIcon(m("turn", "left")), "corner-up-left");
  assert.equal(maneuverIcon(m("turn", "sharp right")), "corner-up-right");
  assert.equal(maneuverIcon(m("turn", "slight left")), "arrow-up-left");
  assert.equal(maneuverIcon(m("continue", "straight")), "arrow-up");
  assert.equal(maneuverIcon(m("turn", "uturn")), "rotate-ccw");
  assert.equal(maneuverIcon(m("roundabout", "right")), "refresh-cw");
  assert.equal(maneuverIcon(m("arrive", null)), "flag");
  assert.equal(maneuverIcon(m("depart", null)), "navigation");
  assert.equal(maneuverIcon(null), "map-pin");
});

test("navigationNotice: the foreground-service text while navigating", () => {
  assert.deepEqual(navigationNotice("to_pickup"), {
    title: "MOVE: Navigating to pickup — tap to return",
    body: "Sharing your location with your passenger.",
  });
  assert.equal(navigationNotice("to_dropoff").title, "MOVE: Navigating to drop-off — tap to return");
});

// ── Fix round 1 ──────────────────────────────────────────────────────────────

// A hairpin: 300 m north, 20 m east, then 300 m back south, 20 m from the
// first arm (common on Apayao mountain roads).
const H1 = north(A, 300);
const H2 = east(H1, 20);
const H3: LatLon = { lat: A.lat, lon: H2.lon };
const HAIRPIN: NavRouteInput = {
  leg: "to_pickup",
  destination: { ...H3, address: null },
  distanceM: 620,
  durationS: 80,
  polyline: encodePolyline6([A, H1, H2, H3]),
  steps: [
    step("depart", null, A, 300),
    step("turn", "right", H1, 20),
    step("turn", "right", H2, 300),
    step("arrive", null, H3, 0),
  ],
};

test("navProgress (I2): a fix near the far arm of a hairpin stays on the near arm", () => {
  const prepared = prepareRoute(HAIRPIN);
  const prev = navProgress(prepared, fix(north(A, 240)), NOW, null)!;
  assert.equal(prev.stepIndex, 1);
  // 12 m east of the first arm is 8 m from the second arm (along ~370 m),
  // but 1 s later the trike cannot be there.
  const p = navProgress(prepared, fix(east(north(A, 250), 12), { atMs: NOW + 1000 }), NOW + 1000, prev)!;
  assert.ok(p.alongM < 300, `snapped to ${p.alongM}`);
  near(p.offRouteM, 12, 1);
  assert.equal(p.stepIndex, 1, "the hairpin's turn is not skipped");
  // Driving round the apex normally advances as usual.
  const round = navProgress(prepared, fix(east(H1, 10), { atMs: NOW + 8000 }), NOW + 8000, p)!;
  assert.equal(round.stepIndex, 2);
});

test("navProgress (I2): on a parallel road off route the step does not advance", () => {
  const prepared = prepareRoute(ROUTE);
  const prev = navProgress(prepared, fix(north(A, 100)), NOW, null)!;
  assert.equal(prev.stepIndex, 1);
  // 70 m east of the route, beyond the corner: the nearest route point is
  // after the turn, but the fix is 100 m off route, so step 1 stays.
  const later = NOW + 60_000;
  const p = navProgress(prepared, fix(east(north(A, 700), 70), { atMs: later }), later, prev)!;
  assert.ok(p.offRouteM > 50);
  assert.equal(p.stepIndex, 1);
});

test("isGoodFix (M5): a fix stamped more than 30 s in the future is not good", () => {
  assert.equal(isGoodFix(fix(A, { atMs: NOW + 30_000 }), NOW), true);
  assert.equal(isGoodFix(fix(A, { atMs: NOW + 30_001 }), NOW), false);
});

test("voicePrompt (M5): a distance jittering around 300 m and 50 m still speaks once each", () => {
  let s = speak(INITIAL_VOICE_STATE, 1, 500).state;
  let far = 0;
  let nearCount = 0;
  for (const d of [310, 290, 310, 290, 305, 60, 45, 60, 45, 55, 40]) {
    const r = speak(s, 1, d);
    s = r.state;
    if (r.prompt?.kind === "far") far++;
    if (r.prompt?.kind === "near") nearCount++;
  }
  assert.equal(far, 1);
  assert.equal(nearCount, 1);
});

test("routeFailureStep (I1): the failure shows after 3 in a row while online", () => {
  const on = { online: true };
  let r = routeFailureStep(0, "other", on);
  assert.deepEqual(r, { count: 1, showFailure: false });
  r = routeFailureStep(r.count, "network", on);
  assert.equal(r.showFailure, false);
  r = routeFailureStep(r.count, "other", on);
  assert.equal(r.count, SHOW_FAILURE_AFTER);
  assert.equal(r.showFailure, true);
  assert.deepEqual(routeFailureStep(r.count, "success", on), { count: 0, showFailure: false });
});

test("routeFailureStep (I1): the coded 503 shows it at once; 429, GPS waits and offline never do", () => {
  const on = { online: true };
  assert.equal(routeFailureStep(0, "unavailable", on).showFailure, true);
  assert.deepEqual(routeFailureStep(2, "rate_limited", on), { count: 2, showFailure: false });
  assert.deepEqual(routeFailureStep(2, "waiting_gps", on), { count: 2, showFailure: false });
  assert.deepEqual(routeFailureStep(2, "network", { online: false }), { count: 2, showFailure: false });
  assert.deepEqual(routeFailureStep(2, "not_navigable", on), { count: 2, showFailure: false });
});

test("classifyRouteError (I1): a 502 HTML body (parse error with a status) and a 400 count as failures", () => {
  const parseError = Object.assign(new Error("Unexpected token <"), { name: "ResponseParseError", status: 502 });
  assert.deepEqual(classifyRouteError(parseError), { kind: "other" });
  assert.deepEqual(classifyRouteError(apiError(400, { error: "outside Apayao" })), { kind: "other" });
  assert.deepEqual(classifyRouteError(apiError(503, null)), { kind: "other" });
});

test("noticeRestartWanted (I4): a text-only change restarts only a running task in the foreground", () => {
  const base = { running: true, startedLeg: null, desiredLeg: "to_pickup" as const, appActive: true };
  assert.equal(noticeRestartWanted(base), true);
  assert.equal(noticeRestartWanted({ ...base, appActive: false }), false, "deferred in the background");
  assert.equal(noticeRestartWanted({ ...base, running: false }), false, "never starts the task");
  assert.equal(noticeRestartWanted({ ...base, startedLeg: "to_pickup" }), false, "no change");
});

test("resumeDecision (I5 round 2): reopen only an active trip of this driver", () => {
  const me = "user-1";
  for (const status of ["accepted", "arrived", "in_progress"]) {
    assert.equal(resumeDecision({ ok: true, trip: { status, driverId: me } }, me), "resume", status);
  }
  for (const status of ["completed", "cancelled", "matched", "requested", "expired"]) {
    assert.equal(resumeDecision({ ok: true, trip: { status, driverId: me } }, me), "forget", status);
  }
  assert.equal(resumeDecision({ ok: true, trip: { status: "accepted", driverId: "user-2" } }, me), "forget");
  assert.equal(resumeDecision({ ok: true, trip: { status: "accepted", driverId: null } }, me), "forget");
  assert.equal(resumeDecision({ ok: true, trip: null }, me), "forget");
});

test("resumeDecision (I5 round 2): forget only when the trip is definitely gone", () => {
  const me = "user-1";
  const err = (status: number) => ({ ok: false as const, error: { status } });
  assert.equal(resumeDecision(err(404), me), "forget");
  assert.equal(resumeDecision(err(403), me), "forget");
  // Not reachable now: keep the marker (its 12 h expiry still applies).
  assert.equal(resumeDecision(err(500), me), "keep");
  assert.equal(resumeDecision(err(502), me), "keep");
  assert.equal(resumeDecision(err(503), me), "keep");
  assert.equal(resumeDecision(err(401), me), "keep");
  assert.equal(resumeDecision({ ok: false, error: new TypeError("Network request failed") }, me), "keep");
  const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
  assert.equal(resumeDecision({ ok: false, error: timeout }, me), "keep");
  assert.equal(resumeDecision({ ok: false, error: null }, me), "keep");
});
