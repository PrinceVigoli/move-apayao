import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type {
  MapLine,
  MapLiveCtrike,
  MapLiveEjeep,
  MapLiveEtrike,
  MapLiveResponse,
  MapRoutesResponse,
} from "@workspace/api-client-react";
import {
  askRoutesAgain,
  homeDirection,
  homeLines,
  homeStops,
  homeVehicles,
  limited,
  LIVE_POLL_MS,
  LIVE_STALE_MS,
  liveView,
  moveEjeep,
  newestLive,
  nextDepartureText,
  nothingOnline,
  ROUTES_MAX_AGE_MS,
  serviceCount,
  shownRouteId,
  toggleFilter,
  type HomeView,
} from "./live-map";
import { isOfflineFailure } from "./offline-errors";
import { OLD_SERVER_ROUTES, routesFromServiceMap } from "./old-server";

// 08:00 in Manila on 24 December 2026.
const NOW = Date.parse("2026-12-24T00:00:00.000Z");
const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString();

const ejeep = (over: Partial<MapLiveEjeep> = {}): MapLiveEjeep => ({
  id: 1, unitLabel: "E-jeep 1", lat: 18.25, lon: 121.35, capturedAt: at(-5), runId: 40, direction: "to_asc",
  status: "on_route", nextStopName: "Luna NHS", placesFree: 17, capacity: 29, ...over,
});
const etrike = (id: number, over: Partial<MapLiveEtrike> = {}): MapLiveEtrike => ({
  id, routeId: 12, routeName: "Luna loop", plateNumber: "AB 123", lat: 18.33, lon: 121.37, capturedAt: at(-5),
  full: false, directionLabel: "towards Luna", ...over,
});
const ctrike = (driverId: string, over: Partial<MapLiveCtrike> = {}): MapLiveCtrike => ({
  driverId, firstName: "Ramon", plateNumber: "ABC 123", vehicleColor: "Blue", rating: 4.9, isNewDriver: false,
  lat: 18.3, lon: 121.36, capturedAt: at(-5), ...over,
});
type Vehicles = { ejeep?: MapLiveEjeep[]; etrikes?: MapLiveEtrike[]; ctrikes?: MapLiveCtrike[] };
const live = (v: Vehicles = {}, over: Partial<MapLiveResponse> = {}): MapLiveResponse => {
  const part = <T>(vehicles: T[] = []) => ({ online: vehicles.length, vehicles });
  return {
    generatedAt: at(0), staleAfterSeconds: 180, ejeep: part(v.ejeep), etrikes: part(v.etrikes), ctrikes: part(v.ctrikes),
    nextEjeepDeparture: null, unavailable: [], ...over,
  };
};
const busy = live({ ejeep: [ejeep()], etrikes: [etrike(7), etrike(8, { routeId: 13 })], ctrikes: [ctrike("a")] });

// (38.5, -120.2) → (40.7, -120.95) → (43.252, -126.453)
const line: MapLine = { polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@", lengthM: 900_000, stopMeasuresM: [0, 900_000], stopPinned: [true, true] };
const stop = (key: string, pinned = true) => ({ key, name: key, lat: pinned ? 18.2 : null, lon: pinned ? 121.3 : null });
const etrikeRoute = (id: number, over = {}) => ({
  id, name: `Route ${id}`, fare: 15, municipality: "Luna", stopsVersion: 1, line,
  stops: [1, 2].map((n) => ({ id: id * 10 + n, name: `Stop ${n}`, sequence: n, lat: 18.3, lon: 121.4, isEnd: false, directionLabel: "towards Luna" })),
  ...over,
});
const routes = (over: Partial<MapRoutesResponse> = {}): MapRoutesResponse => ({
  version: "v1", hopRadiusM: 100, attribution: "© OpenStreetMap contributors",
  ejeep: {
    serviceId: 1, name: "Loop", unitLabel: "E-jeep 1",
    directions: [
      { direction: "to_asc", stops: [stop("market", false), stop("payanan"), stop("asc")], line, noLineReason: null },
      { direction: "to_pudtol", stops: [stop("asc"), stop("tumog"), stop("market", false)], line, noLineReason: null },
    ],
  },
  etrikeRoutes: [etrikeRoute(12), etrikeRoute(13)],
  ...over,
});
const view = (over: Partial<HomeView> = {}): HomeView => ({ filter: "all", routeId: null, direction: "to_asc", ...over });

describe("what the live answer is worth", () => {
  const look = (over: Partial<Parameters<typeof liveView>[0]> = {}) =>
    liveView({ offline: false, data: busy, dataUpdatedAt: NOW, isError: false, askingSinceMs: NOW, nowMs: NOW + 1000, ...over });

  it("a fresh answer is live", () => {
    assert.equal(look().state, "live");
    assert.equal(look().live?.ctrikes.vehicles.length, 1);
    // One failed poll in between changes nothing yet.
    assert.equal(look({ isError: true, nowMs: NOW + LIVE_STALE_MS - 1 }).state, "live");
  });

  it("stale: every vehicle goes, the lines and stops stay", () => {
    for (const stale of [
      look({ offline: true }),
      look({ nowMs: NOW + LIVE_STALE_MS }),
      look({ isError: true, nowMs: NOW + LIVE_STALE_MS, askingSinceMs: NOW + LIVE_STALE_MS - 1 }),
      // The phone's clock was turned back: the age is unknown.
      look({ nowMs: NOW - 3_600_000 }),
    ]) {
      assert.deepEqual(stale, { state: "stale", live: null });
      assert.deepEqual(homeVehicles(stale.live, view()), []);
    }
    assert.equal(homeLines(routes(), view()).length, 4);
    assert.ok(homeStops(routes(), view()).length > 0);
  });

  it("no answer yet is loading, and cannot stay so for ever", () => {
    const none = { data: undefined, dataUpdatedAt: 0 };
    assert.equal(look(none).state, "loading");
    assert.equal(look({ ...none, isError: true }).state, "stale");
    assert.equal(look({ ...none, nowMs: NOW + LIVE_STALE_MS }).state, "stale");
    assert.equal(look({ ...none, offline: true }).state, "stale");
  });

  it("back on Home after a while: no old vehicles, and no false alarm before the first answer", () => {
    const back = look({ askingSinceMs: NOW + 600_000, nowMs: NOW + 600_500 });
    assert.deepEqual(back, { state: "loading", live: null });
  });

  it("an old server is neither live nor stale, also without signal", () => {
    assert.deepEqual(look({ data: null }), { state: "off", live: null });
    assert.deepEqual(look({ data: null, nowMs: NOW + 300_000, offline: true }), { state: "off", live: null });
  });

  it("drops one old position by the server's own clock", () => {
    const answer = live({ ctrikes: [ctrike("old", { capturedAt: at(-181) }), ctrike("new", { capturedAt: at(-180) })] });
    // The phone's clock is a day off: that does not matter.
    const shown = look({ data: answer, dataUpdatedAt: NOW + 86_400_000, askingSinceMs: NOW + 86_400_000, nowMs: NOW + 86_401_000 });
    assert.deepEqual(shown.live?.ctrikes.vehicles.map((v) => v.driverId), ["new"]);
    assert.equal(serviceCount(shown.live, "ctrike", shown.state), "1 online");
  });
});

describe("counts under the three buttons", () => {
  it("words", () => {
    assert.equal(serviceCount(busy, "ejeep", "live"), "1 online");
    assert.equal(serviceCount(busy, "etrike", "live"), "2 online");
    assert.equal(serviceCount(live(), "ctrike", "live"), "none now");
    assert.equal(serviceCount(null, "ctrike", "loading"), "—");
    assert.equal(serviceCount(null, "ctrike", "stale"), "no update");
  });
  it("a part the server could not read is 'no update', not 'none now'", () => {
    const part = live({ ctrikes: [ctrike("a")] }, { unavailable: ["ejeep", "etrikes"] });
    assert.equal(serviceCount(part, "ejeep", "live"), "no update");
    assert.equal(serviceCount(part, "etrike", "live"), "no update");
    assert.equal(serviceCount(part, "ctrike", "live"), "1 online");
  });
  it("an old server gives no count at all, never 'none now'", () => {
    for (const service of ["ejeep", "etrike", "ctrike"] as const) assert.equal(serviceCount(null, service, "off"), "");
  });
  it("nothing online only when every part was read", () => {
    assert.equal(nothingOnline(live()), true);
    assert.equal(nothingOnline(busy), false);
    assert.equal(nothingOnline(live({}, { unavailable: ["ctrikes"] })), false);
    assert.equal(nothingOnline(null), false);
  });
});

describe("answers out of order", () => {
  it("an older answer is dropped", () => {
    const newer = live({ ctrikes: [ctrike("a")] }, { generatedAt: at(10) });
    assert.equal(newestLive(newer, live({}, { generatedAt: at(7) })), newer);
    const next = live({}, { generatedAt: at(20) });
    assert.equal(newestLive(newer, next), next);
    assert.equal(newestLive(undefined, next), next);
    assert.equal(newestLive(null, next), next);
    assert.equal(newestLive(next, null), null);
  });
  it("a server clock that was set back does not freeze the map", () => {
    const next = live({}, { generatedAt: at(-3600) });
    assert.equal(newestLive(live(), next), next);
  });
  it("the live stream moves the e-jeep, never backwards", () => {
    const moved = moveEjeep(busy, { lat: 18.26, lon: 121.36, ts: NOW });
    assert.deepEqual([moved?.ejeep.vehicles[0]!.lat, moved?.ejeep.vehicles[0]!.capturedAt], [18.26, at(0)]);
    assert.equal(busy.ejeep.vehicles[0]!.lat, 18.25, "the old object is untouched");
    assert.equal(moveEjeep(busy, { lat: 1, lon: 1, ts: NOW - 5000 }), busy);
    // A position alone does not put an e-jeep on the map.
    const none = live();
    assert.equal(moveEjeep(none, { lat: 18.26, lon: 121.36, ts: NOW }), none);
    assert.equal(moveEjeep(null, { lat: 18.26, lon: 121.36, ts: NOW }), null);
    assert.equal(moveEjeep(undefined, { lat: 18.26, lon: 121.36, ts: NOW }), undefined);
  });
  it("a poll built just before the stream's position keeps the newer position", () => {
    const moved = moveEjeep(busy, { lat: 18.26, lon: 121.36, ts: NOW + 9000 });
    const poll = live({ ejeep: [ejeep({ capturedAt: at(6), placesFree: 3 })] }, { generatedAt: at(8) });
    const shown = newestLive(moved, poll)!.ejeep.vehicles[0]!;
    assert.deepEqual([shown.lat, shown.capturedAt, shown.placesFree], [18.26, at(9), 3]);
  });
});

describe("filter", () => {
  it("a second tap shows all again", () => {
    assert.equal(toggleFilter("all", "ejeep"), "ejeep");
    assert.equal(toggleFilter("ejeep", "etrike"), "etrike");
    assert.equal(toggleFilter("etrike", "etrike"), "all");
  });

  it("vehicles of the chosen service only; an e-trike route shows its own", () => {
    const ids = (v: Partial<HomeView>) => homeVehicles(busy, view(v)).map((p) => p.id);
    assert.deepEqual(ids({}), ["ejeep-1", "etrike-7", "etrike-8", "ctrike-a"]);
    assert.deepEqual(ids({ filter: "ejeep" }), ["ejeep-1"]);
    assert.deepEqual(ids({ filter: "etrike" }), ["etrike-7", "etrike-8"]);
    assert.deepEqual(ids({ filter: "etrike", routeId: 13 }), ["etrike-8"]);
    assert.deepEqual(ids({ filter: "ctrike" }), ["ctrike-a"]);
  });

  it("a full e-jeep or e-trike says so", () => {
    const pins = homeVehicles(live({ ejeep: [ejeep({ placesFree: 0 })], etrikes: [etrike(7, { full: true })], ctrikes: [ctrike("a")] }), view());
    assert.deepEqual(pins.map((p) => p.full ?? false), [true, true, false]);
    // Unknown is not full.
    assert.equal(homeVehicles(live({ ejeep: [ejeep({ placesFree: null })] }), view())[0]!.full, false);
  });

  it("all: every line, no arrows, small e-jeep stops drawn once", () => {
    const lines = homeLines(routes(), view());
    assert.deepEqual(lines.map((l) => [l.id, l.kind, l.arrows, l.dimmed]), [
      ["ejeep-to_asc", "ejeep", false, false], ["ejeep-to_pudtol", "ejeep", false, false],
      ["etrike-12", "etrike", false, false], ["etrike-13", "etrike", false, false],
    ]);
    const stops = homeStops(routes(), view());
    assert.deepEqual(stops.map((s) => s.name), ["payanan", "asc", "tumog"]);
    assert.ok(stops.every((s) => s.small && s.number === null));
  });

  it("e-jeep: the way it goes has arrows and numbered stops, the way back is faint", () => {
    const back = view({ filter: "ejeep", direction: "to_pudtol" });
    assert.deepEqual(homeLines(routes(), back).map((l) => [l.id, l.arrows, l.dimmed]), [
      ["ejeep-to_asc", false, true], ["ejeep-to_pudtol", true, false],
    ]);
    // The bright line is drawn last, so on top.
    assert.deepEqual(homeLines(routes(), view({ filter: "ejeep" })).map((l) => l.id), ["ejeep-to_pudtol", "ejeep-to_asc"]);
    // A stop without a pin cannot be drawn; the others keep their own number.
    assert.deepEqual(homeStops(routes(), view({ filter: "ejeep" })).map((s) => [s.name, s.number]), [["payanan", 2], ["asc", 3]]);
  });

  it("an old server mixes both directions in one list: all its stops, without a wrong number", () => {
    const old = routesFromServiceMap({
      ejeep: { name: "Loop", stops: [{ name: "Market", lat: 18.2, lon: 121.3 }, { name: "ASC", lat: 18.3, lon: 121.4 }] },
      etrikeRoutes: [],
    });
    for (const direction of ["to_asc", "to_pudtol"] as const) {
      assert.deepEqual(homeStops(old, view({ filter: "ejeep", direction })).map((s) => [s.name, s.number]), [["Market", null], ["ASC", null]]);
    }
  });

  it("no confirmed e-jeep road: no line, still the stops with a pin", () => {
    const noLine = routes();
    for (const d of noLine.ejeep!.directions) Object.assign(d, { line: null, noLineReason: "not_ready" });
    assert.deepEqual(homeLines(noLine, view({ filter: "ejeep" })), []);
    assert.equal(homeStops(noLine, view({ filter: "ejeep" })).length, 2);
  });

  it("e-trike: all routes until one is chosen, then that one with arrows and stops", () => {
    const open = view({ filter: "etrike" });
    assert.deepEqual(homeLines(routes(), open).map((l) => [l.id, l.arrows]), [["etrike-12", false], ["etrike-13", false]]);
    assert.deepEqual(homeStops(routes(), open), []);
    const one = view({ filter: "etrike", routeId: 13 });
    assert.deepEqual(homeLines(routes(), one).map((l) => [l.id, l.arrows]), [["etrike-13", true]]);
    assert.deepEqual(homeStops(routes(), one).map((s) => [s.id, s.number, s.line]), [[131, 1, "etrike"], [132, 2, "etrike"]]);
  });

  it("c-trike: no lines or stops, they go anywhere", () => {
    assert.deepEqual(homeLines(routes(), view({ filter: "ctrike" })), []);
    assert.deepEqual(homeStops(routes(), view({ filter: "ctrike" })), []);
    assert.deepEqual(homeLines(undefined, view()), []);
    assert.deepEqual(homeStops(undefined, view()), []);
  });

  it("the only e-trike route is picked by itself; a removed one is forgotten", () => {
    assert.equal(shownRouteId(routes({ etrikeRoutes: [etrikeRoute(12)] }), null), 12);
    assert.equal(shownRouteId(routes(), null), null);
    assert.equal(shownRouteId(routes(), 13), 13);
    assert.equal(shownRouteId(routes(), 99), null);
    assert.equal(shownRouteId(undefined, 13), null);
  });

  it("the e-jeep's own direction wins; else the choice, else the next departure", () => {
    assert.deepEqual(homeDirection(live({ ejeep: [ejeep({ direction: "to_pudtol" })] }), "to_asc"), { direction: "to_pudtol", running: true });
    const resting = live({ ejeep: [ejeep({ status: "between_trips" })] }, {
      nextEjeepDeparture: { runId: 5, departureAt: at(60), direction: "to_pudtol", fromStopName: "ASC", toStopName: "Market" },
    });
    assert.deepEqual(homeDirection(resting, null), { direction: "to_pudtol", running: false });
    assert.deepEqual(homeDirection(resting, "to_asc"), { direction: "to_asc", running: false });
    assert.deepEqual(homeDirection(null, null), { direction: "to_asc", running: false });
  });
});

describe("next e-jeep", () => {
  const next = (departureAt: string, direction: "to_asc" | "to_pudtol" = "to_asc") =>
    nextDepartureText(live({}, { nextEjeepDeparture: { runId: 5, departureAt, direction, fromStopName: "x", toStopName: "y" } }));
  it("today, tomorrow, none left", () => {
    // 09:30 and next day 06:30 in Manila.
    assert.equal(next("2026-12-24T01:30:00.000Z"), "Next e-jeep leaves Pudtol at 9:30 AM.");
    assert.equal(next("2026-12-24T22:30:00.000Z"), "Next e-jeep leaves Pudtol tomorrow at 6:30 AM.");
    assert.equal(next("2026-12-24T01:30:00.000Z", "to_pudtol"), "Next e-jeep leaves Luna at 9:30 AM.");
    assert.equal(nextDepartureText(live()), "No more e-jeep trips today.");
  });
  it("a trip whose time has passed but has not left is called late", () => {
    const text = (minutes: number) => next(new Date(Date.parse(live().generatedAt) + minutes * 60_000).toISOString());
    assert.match(text(-12), /^Next e-jeep leaves Pudtol late, it was due at \d{1,2}:\d{2} [AP]M\.$/);
    assert.match(text(0), /^Next e-jeep leaves Pudtol at /);
    assert.match(text(3), /^Next e-jeep leaves Pudtol at /);
  });
});

describe("asking", () => {
  it("the routes are asked again when old, and at once after the server was updated", () => {
    const saved = { version: "v1", updatedAt: NOW, liveKnown: true };
    assert.equal(askRoutesAgain(saved, NOW + ROUTES_MAX_AGE_MS - 1), false);
    assert.equal(askRoutesAgain(saved, NOW + ROUTES_MAX_AGE_MS), true);
    assert.equal(askRoutesAgain({ ...saved, updatedAt: 0, version: undefined }, NOW), true);
    assert.equal(askRoutesAgain(saved, NOW - 60_000), true, "clock turned back");
    assert.equal(askRoutesAgain({ ...saved, version: OLD_SERVER_ROUTES }, NOW + 1), true);
    assert.equal(askRoutesAgain({ ...saved, version: OLD_SERVER_ROUTES, liveKnown: false }, NOW + 1), false);
  });

  it("a request that hangs is given up, so the next poll can ask again", async () => {
    let seen: AbortSignal | undefined;
    const hang = (signal: AbortSignal) => {
      seen = signal;
      return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
    };
    // No answer in time is no signal, for every page that asks what went wrong.
    await assert.rejects(limited(hang, 5), (error) => isOfflineFailure(error));
    assert.equal(seen?.aborted, true);
    const outer = new AbortController();
    const cancelled = limited(hang, 60_000, outer.signal);
    outer.abort();
    await assert.rejects(cancelled, /aborted/);
    assert.equal(await limited(async () => 4, 60_000), 4);
  });

  it("lines and stops that never arrive are given up too", () => {
    const hook = readFileSync(new URL("../hooks/useLiveMap.ts", import.meta.url), "utf8");
    assert.match(hook, /queryFn: \(\{ signal \}\) => limited\(askMapRoutes, ROUTES_TIMEOUT_MS, signal\)/);
  });

  it("the poll runs only while Home is in front, on its own timer", () => {
    const hook = readFileSync(new URL("../hooks/useLiveMap.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const poll = hook.match(/useFocusEffect\(\s*useCallback\(\(\) => \{[\s\S]*?\}, \[[^\]]*\]\),\s*\);/)?.[0] ?? "";
    assert.ok(poll, "the live poll is a focus effect");
    assert.match(poll, /setInterval\(\(\) => \{\s*if \(inFront\) tick\(\);\s*\}, LIVE_POLL_MS\)/);
    assert.match(poll, /clearInterval\(timer\)/);
    assert.match(poll, /let inFront = true;/);
    assert.match(poll, /inFront = isForegroundAppState\(state\);/);
    assert.doesNotMatch(hook, /AppState\.currentState/);
    assert.doesNotMatch(hook, /refetchInterval/);
    assert.equal(LIVE_POLL_MS, 10_000);
    assert.equal(LIVE_STALE_MS, 30_000);
  });

  it("a stream position never makes an old answer look new", () => {
    const stream = readFileSync(new URL("../hooks/useFixedLoopLive.tsx", import.meta.url), "utf8");
    assert.match(stream, /moveEjeep\(/);
    assert.match(stream, /updatedAt: known\.dataUpdatedAt/);
  });
});
