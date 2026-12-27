import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildRouteUrl,
  fetchNavigationRoute,
  formatDistance,
  mapOsrmRoute,
  navigationTarget,
  parseNavigationQuery,
  pickOrigin,
  stepInstruction,
  type NavStepInput,
} from "./navigation";
import { FUTURE_FIX_SKEW_MS, LIVE_POSITION_MAX_AGE_MS } from "./freshness";
import { NAVIGABLE, TRIP_STATUSES } from "./trip-status";

/**
 * Part 25 navigation route proxy. OSRM answers are committed fixtures shaped
 * like real `/route` responses; no test touches the network.
 */
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/osrm/${name}.json`, import.meta.url), "utf8"));

const step = (
  type: string,
  modifier: string | null = null,
  extra: Partial<Omit<NavStepInput, "maneuver">> & { exit?: number | null; bearingAfter?: number | null } = {},
): NavStepInput => ({
  maneuver: {
    type,
    modifier,
    location: { lat: 18.28, lon: 121.37 },
    bearingAfter: extra.bearingAfter ?? null,
    exit: extra.exit ?? null,
  },
  distanceM: extra.distanceM ?? 200,
  durationS: extra.durationS ?? 30,
  name: extra.name ?? "",
  ref: extra.ref ?? null,
});

// ── stepInstruction ─────────────────────────────────────────────────────────

test("turns: each modifier, with and without a road name", () => {
  assert.equal(stepInstruction(step("turn", "left")), "Turn left");
  assert.equal(stepInstruction(step("turn", "left", { name: "Rizal St." })), "Turn left onto Rizal St.");
  assert.equal(stepInstruction(step("turn", "right")), "Turn right");
  assert.equal(stepInstruction(step("turn", "right", { name: "Rizal St." })), "Turn right onto Rizal St.");
  assert.equal(stepInstruction(step("turn", "slight left")), "Turn slightly left");
  assert.equal(stepInstruction(step("turn", "slight right")), "Turn slightly right");
  assert.equal(stepInstruction(step("turn", "sharp left")), "Turn sharply left");
  assert.equal(stepInstruction(step("turn", "sharp right", { name: "Luna Rd" })), "Turn sharply right onto Luna Rd");
  assert.equal(stepInstruction(step("turn", "straight")), "Go straight");
  assert.equal(stepInstruction(step("turn", "uturn")), "Make a U-turn");
});

test("no modifier: 'Turn onto X' / 'Continue onto X' when named, else plain 'Continue'", () => {
  assert.equal(stepInstruction(step("turn", null)), "Continue");
  assert.equal(stepInstruction(step("turn", null, { name: "Rizal St." })), "Turn onto Rizal St.");
  assert.equal(stepInstruction(step("end of road", null)), "Continue");
  assert.equal(
    stepInstruction(step("end of road", null, { name: "Rizal St." })),
    "At the end of the road, turn onto Rizal St.",
  );
  assert.equal(stepInstruction(step("notification", null, { name: "Rizal St." })), "Continue onto Rizal St.");
  assert.equal(stepInstruction(step("roundabout turn", null)), "Enter the roundabout");
});

test("a blank name is treated as no name; the ref is used when there is no name", () => {
  assert.equal(stepInstruction(step("turn", "left", { name: "   " })), "Turn left");
  assert.equal(stepInstruction(step("turn", "left", { ref: "N111" })), "Turn left onto N111");
  assert.equal(stepInstruction(step("turn", "left", { name: "Rizal St.", ref: "N111" })), "Turn left onto Rizal St.");
  assert.equal(stepInstruction(step("turn", "left", { ref: "N111; AH26" })), "Turn left onto N111 / AH26");
});

test("U-turn on any maneuver type", () => {
  assert.equal(stepInstruction(step("continue", "uturn")), "Make a U-turn");
  assert.equal(stepInstruction(step("end of road", "uturn")), "Make a U-turn");
  assert.equal(stepInstruction(step("turn", "uturn", { name: "Rizal St." })), "Make a U-turn onto Rizal St.");
});

test("continue and new name: distance when unnamed", () => {
  assert.equal(stepInstruction(step("continue", "straight", { distanceM: 1234 })), "Continue for 1.2 km");
  assert.equal(stepInstruction(step("continue", null, { distanceM: 200 })), "Continue for 200 m");
  assert.equal(
    stepInstruction(step("continue", "straight", { distanceM: 1234, name: "Rizal St." })),
    "Continue on Rizal St. for 1.2 km",
  );
  assert.equal(stepInstruction(step("continue", "left")), "Bear left");
  assert.equal(stepInstruction(step("continue", "slight right", { name: "Luna Rd" })), "Bear right onto Luna Rd");
  assert.equal(stepInstruction(step("continue", "sharp left")), "Turn sharply left");
  assert.equal(stepInstruction(step("new name", "slight left", { name: "Luna Rd" })), "Bear left onto Luna Rd");
  assert.equal(stepInstruction(step("new name", "straight", { name: "Rizal St." })), "Continue onto Rizal St.");
  assert.equal(stepInstruction(step("new name", "straight", { distanceM: 850 })), "Continue for 850 m");
  assert.equal(stepInstruction(step("continue", "straight", { distanceM: 4 })), "Continue");
});

test("fork and use lane: keep left / right / straight", () => {
  assert.equal(stepInstruction(step("fork", "slight right")), "Keep right");
  assert.equal(stepInstruction(step("fork", "right")), "Keep right");
  assert.equal(stepInstruction(step("fork", "slight left", { name: "Rizal St." })), "Keep left onto Rizal St.");
  assert.equal(stepInstruction(step("fork", "straight")), "Keep straight");
  assert.equal(stepInstruction(step("use lane", "left")), "Keep left");
  assert.equal(stepInstruction(step("use lane", "straight")), "Continue straight");
});

test("merge, ramps and end of road", () => {
  assert.equal(stepInstruction(step("merge", "slight left")), "Merge left");
  assert.equal(stepInstruction(step("merge", "right", { name: "Maharlika Hwy" })), "Merge right onto Maharlika Hwy");
  assert.equal(stepInstruction(step("merge", null)), "Merge");
  assert.equal(stepInstruction(step("on ramp", "slight right")), "Take the ramp on the right");
  assert.equal(stepInstruction(step("off ramp", "left")), "Take the exit on the left");
  assert.equal(stepInstruction(step("off ramp", null)), "Take the exit");
  assert.equal(stepInstruction(step("end of road", "left")), "At the end of the road, turn left");
  assert.equal(
    stepInstruction(step("end of road", "right", { name: "Rizal St." })),
    "At the end of the road, turn right onto Rizal St.",
  );
});

test("roundabouts: the exit number as an ordinal", () => {
  assert.equal(stepInstruction(step("roundabout", "right", { exit: 2 })), "At the roundabout, take the 2nd exit");
  assert.equal(stepInstruction(step("roundabout", "right", { exit: 1 })), "At the roundabout, take the 1st exit");
  assert.equal(stepInstruction(step("rotary", "left", { exit: 3 })), "At the roundabout, take the 3rd exit");
  assert.equal(stepInstruction(step("roundabout", "right", { exit: 4 })), "At the roundabout, take the 4th exit");
  assert.equal(stepInstruction(step("roundabout", "right", { exit: 11 })), "At the roundabout, take the 11th exit");
  assert.equal(stepInstruction(step("roundabout", "right", { exit: 22 })), "At the roundabout, take the 22nd exit");
  assert.equal(
    stepInstruction(step("roundabout", "right", { exit: 2, name: "Rizal St." })),
    "At the roundabout, take the 2nd exit onto Rizal St.",
  );
  assert.equal(stepInstruction(step("roundabout", "right")), "Enter the roundabout");
  assert.equal(stepInstruction(step("roundabout turn", "left")), "At the roundabout, turn left");
  assert.equal(stepInstruction(step("exit roundabout", "right", { name: "Rizal St." })), "Exit the roundabout onto Rizal St.");
  assert.equal(stepInstruction(step("exit rotary", "right")), "Exit the roundabout");
});

test("depart: heading from bearing_after, with and without a name", () => {
  assert.equal(stepInstruction(step("depart", null, { bearingAfter: 9 })), "Head north");
  assert.equal(stepInstruction(step("depart", null, { bearingAfter: 84, name: "Rizal St." })), "Head east on Rizal St.");
  assert.equal(stepInstruction(step("depart", null, { bearingAfter: 225 })), "Head southwest");
  assert.equal(stepInstruction(step("depart", null, { bearingAfter: 350 })), "Head north");
  assert.equal(stepInstruction(step("depart", null)), "Start driving");
});

test("arrive: names the leg's destination", () => {
  assert.equal(stepInstruction(step("arrive"), "to_pickup"), "You have arrived at the pickup");
  assert.equal(stepInstruction(step("arrive"), "to_dropoff"), "You have arrived at the drop-off");
  assert.equal(stepInstruction(step("arrive")), "You have arrived");
});

test("notification and unknown types fall back on the modifier", () => {
  assert.equal(stepInstruction(step("notification", "left")), "Turn left");
  assert.equal(stepInstruction(step("something new", "straight", { distanceM: 300 })), "Continue for 300 m");
  assert.equal(stepInstruction(step("something new", "right", { name: "Rizal St." })), "Turn right onto Rizal St.");
});

test("formatDistance rounds to 10 m below 1 km and to 0.1 km above", () => {
  assert.equal(formatDistance(0), "0 m");
  assert.equal(formatDistance(14), "10 m");
  assert.equal(formatDistance(196), "200 m");
  assert.equal(formatDistance(996), "1 km");
  assert.equal(formatDistance(1234), "1.2 km");
  assert.equal(formatDistance(2000), "2 km");
  assert.equal(formatDistance(12_345), "12 km");
});

// ── URL ─────────────────────────────────────────────────────────────────────

test("buildRouteUrl: lon,lat to 6 places and the pinned options", () => {
  const url = buildRouteUrl(
    "http://osrm:5000",
    { lat: 18.2830001, lon: 121.372 },
    { lat: 18.2902, lon: 121.3771 },
  );
  assert.equal(
    url,
    "http://osrm:5000/route/v1/driving/121.372000,18.283000;121.377100,18.290200" +
      "?steps=true&overview=full&geometries=polyline6&annotations=distance,duration&continue_straight=default",
  );
  assert.ok(!url.includes("alternatives=true"));
});

// ── Destination by trip status ──────────────────────────────────────────────

const trip = (status: string) => ({
  status,
  pickupLat: 18.29,
  pickupLon: 121.37,
  pickupAddress: "Pudtol Plaza",
  dropoffLat: 18.25,
  dropoffLon: 121.4,
  dropoffAddress: null,
});

test("navigationTarget: accepted -> pickup, in_progress -> drop-off, else null", () => {
  assert.deepEqual(navigationTarget(trip("accepted")), {
    leg: "to_pickup",
    destination: { lat: 18.29, lon: 121.37, address: "Pudtol Plaza" },
  });
  assert.deepEqual(navigationTarget(trip("in_progress")), {
    leg: "to_dropoff",
    destination: { lat: 18.25, lon: 121.4, address: null },
  });
  for (const status of TRIP_STATUSES) {
    const target = navigationTarget(trip(status));
    assert.equal(target !== null, (NAVIGABLE as readonly string[]).includes(status), status);
  }
  assert.deepEqual([...NAVIGABLE].sort(), ["accepted", "in_progress"]);
});

// ── Query and origin ────────────────────────────────────────────────────────

test("parseNavigationQuery: tripId required, from both-or-neither and inside Apayao", () => {
  assert.deepEqual(parseNavigationQuery({ tripId: "42", fromLat: "18.28", fromLon: "121.37" }), {
    ok: true,
    tripId: 42,
    from: { lat: 18.28, lon: 121.37 },
  });
  assert.deepEqual(parseNavigationQuery({ tripId: "42" }), { ok: true, tripId: 42, from: null });
  assert.equal(parseNavigationQuery({}).ok, false);
  assert.equal(parseNavigationQuery({ tripId: "abc" }).ok, false);
  assert.equal(parseNavigationQuery({ tripId: "0" }).ok, false);
  assert.equal(parseNavigationQuery({ tripId: "42", fromLat: "18.28" }).ok, false);
  assert.equal(parseNavigationQuery({ tripId: "42", fromLat: "x", fromLon: "121.37" }).ok, false);
  // Swapped coordinates land outside Apayao.
  const swapped = parseNavigationQuery({ tripId: "42", fromLat: "121.37", fromLon: "18.28" });
  assert.equal(swapped.ok, false);
  assert.match((swapped as { error: string }).error, /inside Apayao/);
  assert.equal(parseNavigationQuery({ tripId: ["1", "2"] }).ok, false);
});

test("pickOrigin: the client's position first, else a fresh server fix inside Apayao", () => {
  const now = new Date("2026-12-15T00:10:00Z");
  const client = { lat: 18.28, lon: 121.37 };
  const fresh = { lat: 18.29, lon: 121.38, capturedAt: new Date(now.getTime() - 30_000) };
  assert.deepEqual(pickOrigin(client, fresh, now), client);
  assert.deepEqual(pickOrigin(null, fresh, now), { lat: 18.29, lon: 121.38 });
  // Future-dated: within the skew allowance it is fresh, beyond it is not (M1).
  const skewed = { ...fresh, capturedAt: new Date(now.getTime() + FUTURE_FIX_SKEW_MS) };
  assert.deepEqual(pickOrigin(null, skewed, now), { lat: 18.29, lon: 121.38 });
  const future = { ...fresh, capturedAt: new Date(now.getTime() + FUTURE_FIX_SKEW_MS + 1) };
  assert.equal(pickOrigin(null, future, now), null);
  assert.deepEqual(pickOrigin(client, future, now), client);
  const stale = { ...fresh, capturedAt: new Date(now.getTime() - LIVE_POSITION_MAX_AGE_MS) };
  assert.equal(pickOrigin(null, stale, now), null);
  assert.equal(pickOrigin(null, { ...fresh, lat: 14.6, lon: 121.0 }, now), null);
  assert.equal(pickOrigin(null, null, now), null);
});

// ── Response mapping ────────────────────────────────────────────────────────

const pickupTarget = navigationTarget(trip("accepted"))!;

test("mapOsrmRoute maps the fixture: totals, polyline and steps with instructions", () => {
  const route = mapOsrmRoute(fixture("route-ok"), pickupTarget);
  assert.equal(route.leg, "to_pickup");
  assert.deepEqual(route.destination, pickupTarget.destination);
  assert.equal(route.distanceM, 1012.6);
  assert.equal(route.durationS, 141.3);
  assert.equal(route.polyline, "o~{za@_u}nfFwcAoKoKooBwgDg^w|Aw|AgiBwcA");
  assert.deepEqual(
    route.steps.map((s) => s.instruction),
    [
      "Head north",
      "Turn right",
      "Turn left onto Rizal St.",
      "At the roundabout, take the 2nd exit onto Rizal St.",
      "Keep right onto Rizal St.",
      "You have arrived at the pickup",
    ],
  );
  assert.deepEqual(route.steps[3], {
    maneuver: {
      type: "roundabout",
      modifier: "right",
      location: { lat: 18.287, lon: 121.3745 },
      bearingAfter: 44,
      exit: 2,
    },
    distanceM: 228.6,
    durationS: 32.1,
    name: "Rizal St.",
    ref: null,
    instruction: "At the roundabout, take the 2nd exit onto Rizal St.",
  });
  assert.equal(route.steps[0]!.maneuver.modifier, null);
  assert.equal(route.steps[0]!.maneuver.exit, null);
});

test("mapOsrmRoute: the drop-off leg's arrive step", () => {
  const route = mapOsrmRoute(fixture("route-ok"), navigationTarget(trip("in_progress"))!);
  assert.equal(route.steps.at(-1)!.instruction, "You have arrived at the drop-off");
});

test("mapOsrmRoute throws on NoRoute and on malformed bodies", () => {
  assert.throws(() => mapOsrmRoute(fixture("route-noroute"), pickupTarget));
  assert.throws(() => mapOsrmRoute(null, pickupTarget));
  assert.throws(() => mapOsrmRoute({ code: "Ok", routes: [] }, pickupTarget));
  const bad = fixture("route-ok") as { routes: { legs: { steps: { maneuver: unknown }[] }[] }[] };
  bad.routes[0]!.legs[0]!.steps[1]!.maneuver = { type: "turn" };
  assert.throws(() => mapOsrmRoute(bad, pickupTarget));
});

// ── Fetch with the 503 fallback ─────────────────────────────────────────────

function fakeOsrm(status: number, body: unknown) {
  const urls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: impl, urls };
}

const FROM = { lat: 18.283, lon: 121.372 };

test("fetchNavigationRoute: Ok fixture gives the route; one request to the pinned URL", async () => {
  const osrm = fakeOsrm(200, fixture("route-ok"));
  const result = await fetchNavigationRoute(FROM, pickupTarget, { osrmUrl: "http://osrm:5000/", fetch: osrm.fetch });
  assert.equal(result.ok, true);
  assert.equal(osrm.urls.length, 1);
  assert.equal(osrm.urls[0], buildRouteUrl("http://osrm:5000", FROM, pickupTarget.destination));
});

test("fetchNavigationRoute: unavailable when OSRM_URL is unset or blank, with no request", async () => {
  for (const osrmUrl of [null, "", "   "]) {
    const osrm = fakeOsrm(200, fixture("route-ok"));
    const result = await fetchNavigationRoute(FROM, pickupTarget, { osrmUrl, fetch: osrm.fetch });
    assert.deepEqual(result, { ok: false, reason: "not_configured" });
    assert.equal(osrm.urls.length, 0);
  }
});

test("fetchNavigationRoute: unavailable on NoRoute, HTTP 500, non-JSON, network error and timeout", async () => {
  const cases: (typeof fetch)[] = [
    fakeOsrm(400, fixture("route-noroute")).fetch,
    fakeOsrm(500, { code: "InternalError" }).fetch,
    (async () => new Response("<html>", { status: 502 })) as typeof fetch,
    (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch,
    ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        // A real open connection keeps Node awake. Without one, Node 22 may end here and cancel this test.
        const connection = setTimeout(() => {}, 60_000);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(connection);
          reject(init.signal!.reason);
        });
      })) as typeof fetch,
  ];
  for (const impl of cases) {
    const started = Date.now();
    const result = await fetchNavigationRoute(FROM, pickupTarget, {
      osrmUrl: "http://osrm:5000",
      fetch: impl,
      timeoutMs: 30,
    });
    assert.deepEqual(result, { ok: false, reason: "osrm_failed" });
    assert.ok(Date.now() - started < 2_000);
  }
});
