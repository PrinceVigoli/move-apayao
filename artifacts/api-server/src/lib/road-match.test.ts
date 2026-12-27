import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  MAX_MATCH_POINTS,
  buildMatchUrl,
  chunkTrail,
  decodePolyline,
  encodePolyline,
  matchTrail,
  travelledSource,
} from "./road-match";
import { computeTrailDistance, haversineMeters, type TrailPoint } from "./trail-distance";

/**
 * Part 24 road matching. Every OSRM answer here is a committed fixture shaped
 * like a real `/match` response (or built the same way); no test touches the
 * network.
 */
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/osrm/${name}.json`, import.meta.url), "utf8"));

const T0 = new Date("2026-12-15T00:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const point = (seconds: number, lat: number, lon: number, extra: Partial<TrailPoint> = {}): TrailPoint => ({
  lat,
  lon,
  capturedAt: at(seconds),
  accuracyM: 8,
  isMocked: false,
  ...extra,
});

/**
 * Shaped like the VPS spot check: 14 noisy points 15 s apart whose straight
 * lines sum to about 2847 m, matched to 2943 m of road at confidence 0.93.
 */
const okTrail = (): TrailPoint[] =>
  Array.from({ length: 14 }, (_, i) => point(i * 15, 18.2 + i * 0.00197, 121.1 + (i % 2) * 0.00004));

/** Two runs of 6 points, 66 m apart, with `gapSeconds` of silence between them. */
const splitTrail = (gapSeconds: number): TrailPoint[] => [
  ...Array.from({ length: 6 }, (_, i) => point(i * 15, 18.2 + i * 0.0006, 121.1)),
  ...Array.from({ length: 6 }, (_, i) => point(75 + gapSeconds + i * 15, 18.21 + i * 0.0006, 121.1)),
];

const windowOf = (points: TrailPoint[]) => [points[0]!.capturedAt, points[points.length - 1]!.capturedAt] as const;

interface FakeOsrm {
  fetch: typeof fetch;
  urls: string[];
}

function fakeOsrm(answer: (url: string) => { status?: number; body: unknown }): FakeOsrm {
  const urls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const { status = 200, body } = answer(url);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: impl, urls };
}

const near = (actual: number | null, expected: number, tolerance = 1e-6) => {
  assert.notEqual(actual, null);
  assert.ok(Math.abs(actual! - expected) <= tolerance, `${actual} is not ${expected} ± ${tolerance}`);
};

// ── Request building ────────────────────────────────────────────────────────

test("the match URL carries lon,lat pairs, unix timestamps, clamped radiuses and the Part 24 options", () => {
  const points = [
    point(0, 18.2, 121.1, { accuracyM: 2 }),
    point(5, 18.2001, 121.1002, { accuracyM: 12.4 }),
    point(10, 18.2002, 121.1004, { accuracyM: 80 }),
    point(15, 18.2003, 121.1006, { accuracyM: null }),
  ];
  const url = buildMatchUrl("http://osrm:5000/", points);
  const [path, query] = url.split("?");
  assert.equal(
    path,
    "http://osrm:5000/match/v1/driving/121.100000,18.200000;121.100200,18.200100;121.100400,18.200200;121.100600,18.200300",
  );
  const params = new Map(query!.split("&").map((pair) => pair.split("=") as [string, string]));
  const t = Math.floor(T0.getTime() / 1000);
  assert.equal(params.get("timestamps"), `${t};${t + 5};${t + 10};${t + 15}`);
  // clamp(accuracy, 5, 50); unknown accuracy is trusted least.
  assert.equal(params.get("radiuses"), "5;12;50;50");
  assert.equal(params.get("gaps"), "split");
  assert.equal(params.get("tidy"), "true");
  assert.equal(params.get("overview"), "full");
  assert.equal(params.get("geometries"), "polyline6");
  assert.equal(params.get("annotations"), "distance");
});

test("a base URL without a trailing slash builds the same path", () => {
  const points = [point(0, 18.2, 121.1), point(5, 18.2001, 121.1)];
  assert.equal(
    buildMatchUrl("http://osrm:5000", points).split("?")[0],
    buildMatchUrl("http://osrm:5000/", points).split("?")[0],
  );
});

// ── Chunking ────────────────────────────────────────────────────────────────

test("trails are chunked at 100 points with a one-point overlap", () => {
  // 100 keeps each GET URL near 4 KB; osrm-routed itself allows up to 500.
  assert.equal(MAX_MATCH_POINTS, 100);
  const points = Array.from({ length: 250 }, (_, i) => point(i * 5, 18.2 + i * 0.00005, 121.1));
  const chunks = chunkTrail(points);
  assert.deepEqual(chunks.map((c) => c.points.length), [100, 100, 52]);
  assert.deepEqual(chunks.map((c) => c.offset), [0, 99, 198]);
  assert.equal(chunks[1]!.points[0], chunks[0]!.points[99]);
  assert.equal(chunks[2]!.points[0], chunks[1]!.points[99]);
  assert.equal(chunks[2]!.points[51], points[249]);
});

test("a trail of at most 100 points is one chunk; 101 points is two", () => {
  const make = (n: number) => Array.from({ length: n }, (_, i) => point(i * 5, 18.2 + i * 0.00005, 121.1));
  assert.deepEqual(chunkTrail(make(100)).map((c) => c.points.length), [100]);
  assert.deepEqual(chunkTrail(make(101)).map((c) => c.points.length), [100, 2]);
});

test("a full 100-point chunk builds a URL of about 4 KB", () => {
  const points = Array.from({ length: 100 }, (_, i) =>
    point(1_800_000_000 + i * 5, 18.212345 + i * 0.00005, 121.123456, { accuracyM: 12 }),
  );
  const length = buildMatchUrl("http://osrm:5000", points).length;
  assert.ok(length < 4_500, `URL is ${length} characters`);
});

// ── Results ─────────────────────────────────────────────────────────────────

test("a good match gives the matched road distance, its confidence and the polyline", async () => {
  const trail = okTrail();
  const osrm = fakeOsrm(() => ({ body: fixture("match-ok") }));
  const result = await matchTrail(trail, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch });
  assert.equal(osrm.urls.length, 1);
  near(result.distanceKm, 2.9432);
  assert.equal(result.source, "osrm_match");
  // The tidied (null) tracepoint sits inside the matching, so it is covered.
  near(result.confidence, 0.93);
  assert.equal(result.matchedPolyline, "_{yua@_mj~eFolF_XolF~WolF_XolF~WolF_XolF~WolF_X");
  assert.equal(result.keptPoints, 14);
  // The straight-line method on the same points gives less (it cuts corners).
  const gps = computeTrailDistance(trail, ...windowOf(trail));
  near(gps.distanceKm, 2.847, 0.002);
  assert.ok(gps.distanceKm! < result.distanceKm!);
});

test("mocked fixes and fixes worse than 50 m are never sent to OSRM", async () => {
  const trail = okTrail();
  const noisy = [
    ...trail,
    point(7, 18.3, 121.2, { isMocked: true }),
    point(22, 18.201, 121.1, { accuracyM: 80 }),
  ];
  const osrm = fakeOsrm(() => ({ body: fixture("match-ok") }));
  const result = await matchTrail(noisy, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch });
  const coords = osrm.urls[0]!.split("?")[0]!.split("/driving/")[1]!.split(";");
  assert.equal(coords.length, 14);
  assert.ok(!coords.includes("121.200000,18.300000"));
  assert.equal(result.source, "osrm_match");
});

test("points sharing one second are sent once, so timestamps strictly increase", async () => {
  const trail = okTrail();
  const doubled = [...trail, { ...trail[3]!, capturedAt: new Date(trail[3]!.capturedAt.getTime() + 300) }];
  const osrm = fakeOsrm(() => ({ body: fixture("match-ok") }));
  await matchTrail(doubled, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch });
  const stamps = osrm.urls[0]!.split("timestamps=")[1]!.split("&")[0]!.split(";").map(Number);
  assert.equal(stamps.length, 14);
  for (let i = 1; i < stamps.length; i++) assert.ok(stamps[i]! > stamps[i - 1]!);
});

/** A whole-chunk OSRM answer: one 1000 m matching at confidence 0.9 over every point sent. */
function chunkAnswer(url: string) {
  const coords = url.split("?")[0]!.split("/driving/")[1]!.split(";").map((c) => c.split(",").map(Number));
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  return {
    body: {
      code: "Ok",
      matchings: [
        {
          confidence: 0.9,
          distance: 1000,
          duration: 100,
          weight: 100,
          weight_name: "routability",
          geometry: encodePolyline([[first[1]!, first[0]!], [last[1]!, last[0]!]]),
          legs: [],
        },
      ],
      tracepoints: coords.map((c, i) => ({
        alternatives_count: 0,
        waypoint_index: i,
        matchings_index: 0,
        location: c,
        name: "",
        distance: 1,
        hint: "",
      })),
    },
  };
}

test("a trail whose chunks together exceed the time budget falls back to GPS", async () => {
  const points = Array.from({ length: 250 }, (_, i) => point(i * 5, 18.2 + i * 0.00005, 121.1));
  const urls: string[] = [];
  const slow = (async (input: string | URL | Request) => {
    urls.push(String(input));
    await new Promise((resolve) => setTimeout(resolve, 50));
    return new Response(JSON.stringify(chunkAnswer(String(input)).body), { status: 200 });
  }) as typeof fetch;
  const result = await matchTrail(points, ...windowOf(points), {
    osrmUrl: "http://osrm:5000",
    fetch: slow,
    timeoutMs: 1_000,
    budgetMs: 80,
  });
  // Each chunk alone is within its timeout, but two chunks take ≥ 100 ms, so
  // the third is never sent: the budget is spent. (On a cold start the budget
  // can already be gone after the first.)
  assert.ok(urls.length >= 1 && urls.length < 3, `${urls.length} requests`);
  assertGpsFallback(result, points);
});

test("chunk results are summed and the overlap point is not counted twice", async () => {
  const points = Array.from({ length: 250 }, (_, i) => point(i * 5, 18.2 + i * 0.00005, 121.1));
  const osrm = fakeOsrm(chunkAnswer);
  const result = await matchTrail(points, ...windowOf(points), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch });
  assert.equal(osrm.urls.length, 3);
  near(result.distanceKm, 3.0, 1e-9);
  assert.equal(result.source, "osrm_match");
  near(result.confidence, 0.9);
  // Three two-point geometries joined at the shared overlap points: 4 vertices.
  assert.equal(decodePolyline(result.matchedPolyline!).length, 4);
});

// ── Gaps ────────────────────────────────────────────────────────────────────

test("a split shorter than 3 minutes is bridged with a straight line", async () => {
  const trail = splitTrail(120);
  const osrm = fakeOsrm(() => ({ body: fixture("match-split") }));
  const result = await matchTrail(trail, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch });
  const bridge = haversineMeters({ lat: 18.203, lon: 121.1 }, { lat: 18.21, lon: 121.1 });
  near(result.distanceKm, (334.5 + 333.9 + bridge) / 1000);
  assert.equal(result.source, "osrm_match");
  near(result.confidence, (6 * 0.88 + 6 * 0.91) / 12);
  assert.equal(decodePolyline(result.matchedPolyline!).length, 8);
});

test("a split of 3 minutes or more is not bridged and the result is osrm_partial", async () => {
  const trail = splitTrail(240);
  const osrm = fakeOsrm(() => ({ body: fixture("match-split") }));
  const result = await matchTrail(trail, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch });
  near(result.distanceKm, (334.5 + 333.9) / 1000);
  assert.equal(result.source, "osrm_partial");
});

// ── Fallbacks ───────────────────────────────────────────────────────────────

const assertGpsFallback = (result: Awaited<ReturnType<typeof matchTrail>>, trail: TrailPoint[]) => {
  const gps = computeTrailDistance(trail, ...windowOf(trail));
  assert.equal(result.source, gps.source);
  assert.equal(result.distanceKm, gps.distanceKm);
  assert.equal(result.keptPoints, gps.keptPoints);
  assert.equal(result.matchedPolyline, null);
  assert.equal(result.confidence, null);
};

test("confidence-weighted coverage below 0.6 falls back to the GPS distance", async () => {
  const trail = okTrail();
  const osrm = fakeOsrm(() => ({ body: fixture("match-low-confidence") }));
  assertGpsFallback(
    await matchTrail(trail, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch }),
    trail,
  );
  assert.equal(osrm.urls.length, 1);
});

test("NoMatch falls back to the GPS distance", async () => {
  const trail = okTrail();
  const osrm = fakeOsrm(() => ({ status: 400, body: fixture("match-nomatch") }));
  assertGpsFallback(
    await matchTrail(trail, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch }),
    trail,
  );
});

test("an OSRM error or a malformed answer falls back to the GPS distance", async () => {
  const trail = okTrail();
  for (const answer of [
    { status: 500, body: { code: "InternalError" } },
    { status: 400, body: { code: "TooBig", message: "Too many trace coordinates" } },
    { status: 200, body: { code: "Ok", matchings: [], tracepoints: [null] } },
    { status: 200, body: "not json at all" },
  ]) {
    const osrm = fakeOsrm(() => answer);
    assertGpsFallback(
      await matchTrail(trail, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch }),
      trail,
    );
  }
});

test("an unreachable OSRM falls back to the GPS distance", async () => {
  const trail = okTrail();
  const refused = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch;
  assertGpsFallback(await matchTrail(trail, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: refused }), trail);
});

test("an OSRM slower than the timeout falls back to the GPS distance", async () => {
  const trail = okTrail();
  const hang = ((_input: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      // A real open connection keeps Node awake. Without one, Node 22 may end here and cancel the tests after this one.
      const connection = setTimeout(() => {}, 60_000);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(connection);
        reject(init.signal!.reason);
      });
    })) as typeof fetch;
  const started = Date.now();
  const result = await matchTrail(trail, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: hang, timeoutMs: 30 });
  assert.ok(Date.now() - started < 2000);
  assertGpsFallback(result, trail);
});

test("no OSRM_URL means no request and the GPS distance", async () => {
  const trail = okTrail();
  for (const osrmUrl of [null, "", "   "]) {
    const osrm = fakeOsrm(() => ({ body: fixture("match-ok") }));
    assertGpsFallback(await matchTrail(trail, ...windowOf(trail), { osrmUrl, fetch: osrm.fetch }), trail);
    assert.equal(osrm.urls.length, 0);
  }
});

test("too few usable points is no_gps without asking OSRM", async () => {
  const trail = okTrail().slice(0, 5);
  const osrm = fakeOsrm(() => ({ body: fixture("match-ok") }));
  const result = await matchTrail(trail, ...windowOf(trail), { osrmUrl: "http://osrm:5000", fetch: osrm.fetch });
  assert.equal(result.source, "no_gps");
  assert.equal(result.distanceKm, null);
  assert.equal(osrm.urls.length, 0);
});

// ── Source mapping and polyline ─────────────────────────────────────────────

test("source mapping: a partial GPS trail or an unbridged gap makes osrm_partial", () => {
  assert.equal(travelledSource("gps", false), "osrm_match");
  assert.equal(travelledSource("gps", true), "osrm_partial");
  assert.equal(travelledSource("gps_partial", false), "osrm_partial");
  assert.equal(travelledSource("gps_partial", true), "osrm_partial");
});

test("a trail that only covers part of the window is osrm_partial", async () => {
  const trail = okTrail();
  const osrm = fakeOsrm(() => ({ body: fixture("match-ok") }));
  const [start, end] = windowOf(trail);
  const longWindowEnd = new Date(end.getTime() + (end.getTime() - start.getTime()));
  const result = await matchTrail(trail, start, longWindowEnd, { osrmUrl: "http://osrm:5000", fetch: osrm.fetch });
  assert.equal(result.source, "osrm_partial");
  near(result.distanceKm, 2.9432);
});

test("polyline codec round-trips and decodes the reference precision-5 example", () => {
  assert.deepEqual(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@", 5), [
    [38.5, -120.2],
    [40.7, -120.95],
    [43.252, -126.453],
  ]);
  const coords: [number, number][] = [
    [18.2, 121.1],
    [18.203801, 121.100402],
    [17.999999, 121.000001],
  ];
  assert.deepEqual(decodePolyline(encodePolyline(coords)), coords);
});
