import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { FixedLoopRun, FixedLoopService, MapRoutesResponse } from "@workspace/api-client-react";
import {
  alongOf,
  bookingPath,
  bookingProblem,
  closedWord,
  couldNotLoad,
  ejeepPin,
  ejeepStart,
  findTrip,
  keepPlaces,
  nextDeparture,
  pickupBody,
  placeText,
  positionKnown,
  reviewText,
  runLine,
  spotWays,
  startsHere,
  stopChoices,
  stopsNote,
  ticketStillOpen,
  tripRoad,
  type OffPlace,
  type OnPlace,
} from "./ejeep-booking";
import { setDeviceOffline } from "./offline-errors";
import { pointAlong, snapToRoute, type LatLon } from "./route-point";
import { offeredPoints } from "./route-point-copy";

const NOW = Date.parse("2026-12-24T09:00:00.000Z"); // 5:00 PM in Manila
const minutes = (n: number) => new Date(NOW + n * 60_000).toISOString();

const ORIGIN = { lat: 18.2, lon: 121.37 };
const M_LAT = (Math.PI / 180) * 6_371_000;
const M_LON = M_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180);
const at = (east: number, north: number): LatLon => ({ lat: ORIGIN.lat + north / M_LAT, lon: ORIGIN.lon + east / M_LON });

function encode(points: LatLon[]): string {
  let last = [0, 0];
  let out = "";
  for (const p of points) {
    const now = [Math.round(p.lat * 1e5), Math.round(p.lon * 1e5)];
    for (let i = 0; i < 2; i++) {
      const delta = now[i]! - last[i]!;
      let v = delta < 0 ? ~(delta << 1) : delta << 1;
      while (v >= 0x20) {
        out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
        v >>= 5;
      }
      out += String.fromCharCode(v + 63);
    }
    last = now;
  }
  return out;
}

const NAMES = ["Pudtol Market", "Payanan Road", "Luna NHS", "ASC"];
const OUT = NAMES.map((name, i) => ({ key: `o${i}`, name }));
const BACK = [...NAMES].reverse().map((name, i) => ({ key: `r${i}`, name }));
const mapLine = (points: [number, number][]) => ({
  polyline: encode(points.map(([e, n]) => at(e, n))),
  lengthM: 3000,
  stopMeasuresM: [0, 1000, 2000, 3000],
  stopPinned: [true, true, true, true],
});

/** Out along one road going east; back along another one, `apart` metres north. */
function routes(apart = 500, over: Partial<Record<"to_asc" | "to_pudtol", null>> = {}): MapRoutesResponse {
  const pins = (stops: typeof OUT) => stops.map((s, i) => ({ ...s, ...at(i * 1000, 0) }));
  return {
    version: "7",
    hopRadiusM: 100,
    attribution: "",
    ejeep: {
      serviceId: 1,
      name: "Loop",
      unitLabel: "Unit 1",
      directions: [
        { direction: "to_asc", stops: pins(OUT), line: "to_asc" in over ? null : mapLine([[0, 0], [3000, 0]]), noLineReason: null },
        { direction: "to_pudtol", stops: pins(BACK), line: "to_pudtol" in over ? null : mapLine([[3000, apart], [0, apart]]), noLineReason: null },
      ],
    },
    etrikeRoutes: [],
  } as MapRoutesResponse;
}

const run = (over: Partial<FixedLoopRun> = {}): FixedLoopRun => ({
  id: 40,
  serviceDate: "2026-12-24",
  direction: "to_asc",
  unitLabel: "Unit 1",
  departureAt: minutes(30),
  arrivalAt: minutes(75),
  stops: over.direction === "to_pudtol" ? BACK : OUT,
  status: "scheduled",
  currentStopIndex: 0,
  bookingOpen: true,
  pickupOpen: true,
  hasRoadLine: true,
  ...over,
});
const running = (over: Partial<FixedLoopRun> = {}) =>
  run({ id: 39, status: "on_route", departureAt: minutes(-20), bookingOpen: false, currentStopIndex: 1, ...over });
const oldRun = (over: Partial<FixedLoopRun> = {}) => run({ pickupOpen: undefined, hasRoadLine: undefined, ...over });

const service = (activeRun: FixedLoopRun | null, position: LatLon | null = null, updatedAt = minutes(0)): FixedLoopService => ({
  id: 1,
  name: "Loop",
  vehicleId: 1,
  unitLabel: "Unit 1",
  seatedCapacity: 19,
  standingCapacity: 10,
  bookingDays: 7,
  outboundStops: OUT,
  returnStops: BACK,
  vehicleStatus: activeRun ? "on_route" : "scheduled",
  location: position && { ...position, updatedAt },
  activeRun,
});

const LINE = runLine(routes(), run())!;
/** As the picker gives it: snapped onto the road. */
const spot = (east: number, north = 0): Extract<OnPlace, { kind: "spot" }> => ({ kind: "spot", point: snapToRoute(LINE, at(east, north))[0]! });
const stop = (index: number): Extract<OnPlace, { kind: "stop" }> => ({ kind: "stop", index, key: OUT[index]!.key });
const TELL: OffPlace = { kind: "tell_driver" };
/** The line when these stops have no map pin: their metres are only an even guess. */
const guessed = (...unpinned: number[]): typeof LINE => ({
  ...LINE,
  stops: LINE.stops.map((s, i) => ({ ...s, pinned: !unpinned.includes(i) })),
});

describe("how the screen is opened", () => {
  it("reads the tapped e-jeep or the tapped place from Home", () => {
    assert.deepEqual(ejeepStart({ pickup: "1", runId: "40" }), { runId: 40, spot: null });
    assert.deepEqual(ejeepStart({ pickup: "1", lat: "18.3", lon: "121.4" }), { runId: null, spot: { lat: 18.3, lon: 121.4 } });
  });

  it("anything else is the timetable", () => {
    for (const params of [{}, { runId: "40" }, { pickup: "1" }, { pickup: "1", runId: "x" }, { pickup: "1", lat: "18.3" }, { pickup: "1", lat: "", lon: "" }, { pickup: "1", lat: "a", lon: "1" }]) {
      assert.equal(ejeepStart(params), null, JSON.stringify(params));
    }
  });
});

describe("the road line of a trip", () => {
  it("is its direction's line, with the trip's own stops", () => {
    assert.deepEqual(LINE.stops.map((s) => s.id), ["o0", "o1", "o2", "o3"]);
    assert.equal(runLine(routes(), run({ direction: "to_pudtol" }))!.stops[0]!.id, "r0");
  });

  it("no line: stops only, for that trip only", () => {
    assert.equal(runLine(routes(500, { to_asc: null }), run()), null);
    assert.equal(runLine(undefined, run()), null);
    // The direction has a line, but this trip kept its old stops.
    assert.equal(runLine(routes(), run({ hasRoadLine: false })), null);
    assert.equal(runLine(routes(), run({ stops: OUT.slice(1) })), null);
    // An old server cannot book a place on the road.
    assert.equal(runLine(routes(), oldRun()), null);
    assert.equal(runLine(routes(), run({ pickupOpen: false })), null);
    // A ticket's map still shows the road then.
    assert.equal(tripRoad(routes(), run({ pickupOpen: false }))?.stops.length, 4);
    assert.equal(tripRoad(routes(), oldRun()), null);
    assert.equal(tripRoad(routes(), run({ stops: OUT.slice(1) })), null);
  });
});

const screen = readFileSync(new URL("../components/FixedLoopBookingScreen.tsx", import.meta.url), "utf8");

describe("a list that cannot be loaded", () => {
  it("says so once: no 'Loading' again at every poll, until the trips are there", async () => {
    // The real React Query, and a server that answers when the test says so.
    const asked: ((ok: boolean) => void)[] = [];
    const list = new QueryObserver<string>(new QueryClient(), {
      queryKey: ["runs"],
      queryFn: () =>
        new Promise((resolve, reject) =>
          asked.push((ok) => (ok ? resolve("trips") : reject(new Error("Network request failed")))),
        ),
      retry: 1,
      retryDelay: 1,
    });
    const seen: string[] = [];
    const draw = () => {
      const query = list.getCurrentResult();
      const now = query.data ?? (couldNotLoad(query) ? "failed" : "loading");
      if (seen.at(-1) !== now) seen.push(now);
    };
    const close = list.subscribe(draw);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
    draw();
    await settle();
    asked[0]!(false);
    await settle();
    asked[1]!(false);
    await settle();
    void list.refetch(); // the next poll
    await settle();
    assert.equal(list.getCurrentResult().isError, false, "a new try takes it away again");
    asked[2]!(true);
    await settle();
    close();
    assert.deepEqual(seen, ["loading", "failed", "trips"]);
  });

  it("at once without signal, and never over what the phone kept", () => {
    const query = { data: undefined, failureCount: 0, isFetchedAfterMount: false, isError: false, isPending: true, fetchStatus: "fetching" };
    assert.equal(couldNotLoad(query), false);
    assert.equal(couldNotLoad({ ...query, fetchStatus: "paused" }), true);
    assert.equal(couldNotLoad({ ...query, data: { runs: [] }, failureCount: 2, isError: true, isPending: false }), false);
  });

  it("the page: the e-jeep, the search and the timetable, with a button that is busy only after a tap", () => {
    assert.equal(screen.match(/couldNotLoad\((fleet|departures)\)/g)?.length, 3);
    assert.equal(screen.match(/onRetry=\{\(\) => tryAgain\((fleet|departures)\)\}\s*retrying=\{retrying\}/g)?.length, 3);
    assert.match(screen, /setRetrying\(true\);\s*void query\.refetch\(\)\.finally\(\(\) => setRetrying\(false\)\);/);
  });
});

describe("which trip", () => {
  const find = (over: Partial<Parameters<typeof findTrip>[0]>) =>
    findTrip({ start: { runId: null, spot: at(1500, 10) }, way: null, service: service(null), runs: [run()], routes: routes(), lastDay: false, nowMs: NOW, ...over });
  const chosen = (over: Partial<Parameters<typeof findTrip>[0]>) => {
    const found = find({ way: "to_asc", ...over });
    return found.kind === "run" ? found.run.id : found.kind;
  };

  it("the tapped e-jeep's own trip", () => {
    const start = { runId: 39, spot: null };
    assert.equal(chosen({ start, runs: [running(), run()] }), 39);
    assert.equal(chosen({ start, runs: undefined, service: service(running()) }), 39);
    assert.equal(chosen({ start, runs: undefined }), "wait");
    // The road first: without it the stops would open too early.
    assert.equal(chosen({ start, runs: [running()], routes: undefined }), "wait");
    assert.equal(chosen({ start, runs: [running()], routes: null }), 39);
    // The next trip may be tomorrow's.
    assert.equal(chosen({ start, runs: [run()] }), "next_day");
    assert.deepEqual(find({ start, runs: [run()], lastDay: true }), { kind: "none", message: "This trip is closed. Choose another." });
    assert.deepEqual(find({ start, runs: [running({ pickupOpen: false })] }), { kind: "none", message: "This trip is closed. Choose another." });
  });

  it("an old list is no reason to say no: a trip that left very late is open again", () => {
    const start = { runId: 39, spot: null };
    const late = run({ id: 39, departureAt: minutes(-25), bookingOpen: false, pickupOpen: false });
    const now = running({ status: "boarding", currentStopIndex: 0 });
    // What the phone kept says closed, or knows no trip at all.
    assert.equal(chosen({ start, runs: [late], service: service(now), oldRuns: true }), "wait");
    assert.equal(chosen({ start, runs: [], lastDay: true, oldRuns: true }), "wait");
    assert.equal(chosen({ start, runs: [], oldRuns: true }), "wait");
    assert.equal(chosen({ runs: [], oldRuns: true }), "wait");
    // The new answer decides.
    assert.equal(chosen({ start, runs: [now], service: service(now), oldRuns: false }), 39);
    assert.equal(find({ start, runs: [late], service: service(null), oldRuns: false }).kind, "none");
    // A tapped e-jeep opens from the old list too: the page follows the newest copy.
    assert.equal(chosen({ start, runs: [now], oldRuns: true }), 39);
    assert.match(
      screen,
      /oldRuns:\s*\(departures\.isFetching && !departures\.isFetchedAfterMount && departures\.failureCount === 0\) \|\|\s*\(fleet\.isFetching && !fleetAsked && fleet\.failureCount === 0\),/,
    );
  });

  it("a live position is not the answer the page waits for", () => {
    const client = new QueryClient();
    client.setQueryData(["service"], { run: 38 });
    const fleet = new QueryObserver(client, { queryKey: ["service"], queryFn: () => new Promise(() => undefined) });
    const close = fleet.subscribe(() => undefined);
    client.setQueryData(["service"], { run: 38, moved: true }); // hooks/useFixedLoopLive.tsx
    const { isFetching, isFetchedAfterMount } = fleet.getCurrentResult();
    close();
    assert.deepEqual([isFetching, isFetchedAfterMount], [true, true], "React Query counts it as fetched");
    // So the page looks at the end of its own first question.
    assert.match(screen, /if \(fleet\.fetchStatus === "idle"\) setFleetAsked\(true\);\s*\}, \[fleet\.fetchStatus\]\);/);
  });

  it("a tapped place on the route: the trip comes from the new list, not from one that has left since", () => {
    // Kept an hour ago: the 9:30 still open. By now it is over, and the next one is the 11:00.
    const gone = run({ id: 38, departureAt: minutes(-5) });
    const next = run({ id: 40, departureAt: minutes(60) });
    assert.equal(chosen({ runs: [gone, next], oldRuns: false }), 38, "what the old list alone would say");
    assert.equal(chosen({ runs: [gone, next], oldRuns: true }), "wait");
    assert.equal(chosen({ runs: [{ ...gone, status: "completed", bookingOpen: false }, next], oldRuns: false }), 40);
  });

  it("a tapped place: the running e-jeep while the place is ahead, else the next departure", () => {
    const active = running();
    const runs = [active, run({ id: 41, departureAt: minutes(90) }), run()];
    // By its position: 100 m behind the e-jeep still counts as ahead.
    assert.equal(chosen({ runs, service: service(active, at(1400, 5)) }), 39);
    assert.equal(chosen({ runs, service: service(active, at(1590, 5)) }), 39);
    assert.equal(chosen({ runs, service: service(active, at(1700, 5)) }), 40);
    // No fresh position: by the last stop it left.
    assert.equal(chosen({ runs, service: service(active) }), 39);
    assert.equal(chosen({ runs, service: service(active, at(2900, 5), minutes(-5)) }), 39);
    const later = running({ currentStopIndex: 2 });
    assert.equal(chosen({ runs: [later, run()], service: service(later) }), 40);
    // Other direction, or a trip without a line: not that e-jeep.
    assert.equal(chosen({ runs: [running({ direction: "to_pudtol" }), run()] }), 40);
    assert.equal(chosen({ runs: [running({ hasRoadLine: false }), run()] }), 40);
  });

  it("a side road driven in and out: the e-jeep passed on the way in, but still comes back", () => {
    const spur = routes();
    const direction = spur.ejeep!.directions[0]!;
    direction.line = { ...mapLine([[0, 0], [2000, 0], [2000, 1000], [1992, 1000], [1992, 0], [3000, 0]]), lengthM: 5016, stopMeasuresM: [0, 1000, 3000, 5016] };
    const start = { runId: null, spot: at(2001, 500) };
    const atSchool = running({ currentStopIndex: 2 });
    assert.equal(chosen({ start, routes: spur, runs: [atSchool, run()] }), 39);
  });

  it("an e-jeep that is still boarding has passed nothing, wherever it is parked", () => {
    const boarding = running({ status: "boarding", currentStopIndex: 0 });
    assert.equal(chosen({ runs: [boarding, run()], service: service(boarding, at(1900, 5)) }), 39);
  });

  it("no trip left today: looks at the next day, and says so at the end", () => {
    assert.equal(chosen({ runs: [] }), "next_day");
    assert.equal(chosen({ runs: [run({ bookingOpen: false, pickupOpen: false })] }), "next_day");
    // The timetable then opens on the direction that was looked at, also when nobody had to ask.
    assert.deepEqual(find({ way: "to_asc", runs: [], lastDay: true }), { kind: "none", message: "No trips to book in this direction now.", direction: "to_asc" });
    assert.deepEqual(find({ routes: routes(500, { to_asc: null }), runs: [], lastDay: true }), { kind: "none", message: "No trips to book in this direction now.", direction: "to_pudtol" });
    assert.equal(chosen({ runs: undefined }), "wait");
  });

  it("both directions fit: asks, never guesses", () => {
    const asked = find({});
    assert.deepEqual(asked, {
      kind: "ask",
      ways: [
        { direction: "to_asc", town: "Luna", detail: "On the route" },
        { direction: "to_pudtol", town: "Pudtol", detail: "Walk 650 m to the route" },
      ],
    });
    // The other road is too far to walk to: only one direction fits.
    assert.equal(find({ routes: routes(2500) }).kind, "run");
    assert.deepEqual(spotWays(routes(2500), at(1500, 10)).map((w) => w.direction), ["to_asc"]);
    // Far from both: still no dead end.
    assert.equal(spotWays(routes(), at(1500, -9000)).length, 2);
    // Nobody gets on at the end of a trip.
    assert.deepEqual(spotWays(routes(0), at(3000, 0)).map((w) => w.direction), ["to_pudtol"]);
  });

  it("no lines: the stops; none could be loaded: does not say the road is not ready", () => {
    const words = "Pick-up along the road is not ready yet. Choose a stop.";
    assert.deepEqual(find({ routes: null }), { kind: "none", message: "The road could not be shown. Choose a stop." });
    assert.deepEqual(find({ routes: routes(500, { to_asc: null, to_pudtol: null }) }), { kind: "none", message: words });
    assert.equal(find({ routes: undefined }).kind, "wait");
  });

  it("the next departure in the same direction", () => {
    const runs = [running(), run({ id: 41, departureAt: minutes(90) }), run({ id: 42, direction: "to_pudtol", departureAt: minutes(10) }), run()];
    assert.equal(nextDeparture(runs, running())?.id, 40);
    assert.equal(nextDeparture(runs, run())?.id, 41);
    assert.equal(nextDeparture([run()], run()), null);
  });

  it("the timetable says that a cancelled departure is cancelled, not only closed", () => {
    assert.equal(closedWord(run({ status: "cancelled", bookingOpen: false })), "Cancelled");
    for (const status of ["scheduled", "boarding", "on_route", "completed"] as const) {
      assert.equal(closedWord(run({ status, bookingOpen: false })), "Closed", status);
    }
    const screen = readFileSync(new URL("../components/FixedLoopBookingScreen.tsx", import.meta.url), "utf8");
    assert.match(screen, /disabled=\{!runOpen\(item\)\}\s*disabledReason=\{closedWord\(item\)\}/);
  });

  it("the phone's own place counts only up to an hour before", () => {
    assert.equal(startsHere(running(), NOW), true);
    assert.equal(startsHere(run({ departureAt: minutes(60) }), NOW), true);
    assert.equal(startsHere(run({ departureAt: minutes(61) }), NOW), false);
  });
});

describe("choosing a stop", () => {
  const reasons = (...args: Parameters<typeof stopChoices>) => stopChoices(...args).map((c) => c.reason);

  it("getting on: not at the last stop, nor where a running e-jeep already was", () => {
    assert.deepEqual(reasons(run(), LINE, "on", null), [null, null, null, "The last stop"]);
    assert.deepEqual(reasons(running(), LINE, "on", null), ["The e-jeep already passed", "The e-jeep already passed", null, "The last stop"]);
    assert.deepEqual(reasons(running({ status: "boarding", currentStopIndex: 0 }), LINE, "on", null)[0], null);
  });

  it("getting off: after getting on", () => {
    assert.deepEqual(reasons(run(), null, "off", stop(1)), ["Before you get on", "You get on here", null, null]);
    assert.deepEqual(reasons(run(), LINE, "off", spot(1500)), ["Before you get on", "Before you get on", null, null]);
    // Less than 50 m after the spot.
    assert.deepEqual(reasons(run(), LINE, "off", spot(1960)), ["Before you get on", "Before you get on", "Too close to where you get on", null]);
  });

  it("a stop without a pin is only a guess: it refuses nothing that the server takes", () => {
    // Stop 1 is somewhere before stop 2's pin, so it can still be after the spot.
    assert.deepEqual(reasons(run(), guessed(1), "off", spot(1500)), ["Before you get on", null, null, null]);
    assert.deepEqual(reasons(run(), guessed(1), "off", spot(2500)), ["Before you get on", "Before you get on", "Before you get on", null]);
    assert.deepEqual(reasons(run(), guessed(1, 2, 3), "off", spot(1960)).slice(1), [null, null, null]);
    // Getting on there: from the last pin before it, not from the guess.
    assert.equal(alongOf(guessed(2), stop(2)), 1000);
    assert.equal(alongOf(LINE, stop(2)), 2000);
    assert.equal(alongOf(guessed(0, 1), stop(1)), 0);
    assert.ok(keepPlaces(run(), guessed(2), stop(2), spot(1500)).off);
    assert.equal(keepPlaces(run(), LINE, stop(2), spot(1500)).off, null);
  });

  it("nobody gets off at a stop that the running e-jeep already left", () => {
    // Without a pin the stop could be after the spot, but it was reached.
    assert.deepEqual(reasons(running(), guessed(1), "off", spot(1500)), ["The e-jeep already passed", "The e-jeep already passed", null, null]);
    assert.deepEqual(reasons(running(), LINE, "off", stop(2)), ["Before you get on", "Before you get on", "You get on here", null]);
  });

  it("the trip left while the passenger was choosing: a stop it passed is dropped", () => {
    assert.deepEqual(keepPlaces(run(), LINE, stop(0), stop(3)).on, stop(0));
    const left = running({ currentStopIndex: 0 });
    assert.deepEqual(keepPlaces(left, LINE, stop(0), stop(3)), { on: null, off: stop(3), changed: false });
    assert.deepEqual(keepPlaces(left, LINE, stop(1), stop(3)).on, stop(1));
    // Only the server knows if a spot was passed.
    assert.ok(keepPlaces(running({ currentStopIndex: 2 }), LINE, spot(1500), stop(3)).on);
  });

  it("why there are only stops", () => {
    const loaded = { loading: false };
    assert.equal(stopsNote(run({ hasRoadLine: false }), loaded), "Pick-up along the road is not ready yet. Choose a stop.");
    assert.equal(stopsNote(run({ hasRoadLine: false }), { loading: true }), "Pick-up along the road is not ready yet. Choose a stop.");
    // The server has a road, the phone does not: say that, not "not ready".
    assert.equal(stopsNote(run(), { loading: true }), null);
    assert.equal(stopsNote(run(), loaded), "The road could not be shown. Choose a stop.");
    assert.equal(stopsNote(run({ status: "completed", bookingOpen: false, pickupOpen: false }), loaded), "This trip is closed. Choose another.");
  });

  it("a choice that no longer fits is dropped", () => {
    const keep = (on: OnPlace | null, off: OffPlace | null, r = run(), line: typeof LINE | null = LINE) => keepPlaces(r, line, on, off);
    assert.deepEqual(keep(stop(0), stop(2)), { on: stop(0), off: stop(2), changed: false });
    assert.deepEqual(keep(stop(2), stop(1)), { on: stop(2), off: null, changed: false });
    assert.deepEqual(keep(spot(1500), spot(1520)).off, null);
    assert.ok(keep(spot(1500), spot(1560)).off);
    assert.deepEqual(keep(spot(1500), TELL).off, TELL);
    // An admin changed the stops or the road.
    const renamed = run({ stops: OUT.map((s) => ({ ...s, key: `n${s.key}` })) });
    assert.deepEqual(keep(stop(0), stop(2), renamed, null), { on: null, off: null, changed: true });
    assert.deepEqual(keep(spot(1500), TELL, run(), null), { on: null, off: TELL, changed: true });
    const moved = runLine(routes(500), run({ direction: "to_pudtol" }))!;
    assert.equal(keep(spot(1000), TELL, run(), moved).on, null);
    assert.equal(keep(spot(1500), spot(2500)).changed, false);
  });
});

describe("booking", () => {
  it("stop to stop with a chosen seat goes the old way; everything else is a pick-up", () => {
    assert.equal(bookingPath(run(), stop(0), stop(3)), "seats");
    assert.equal(bookingPath(oldRun(), stop(0), stop(3)), "seats");
    assert.equal(bookingPath(run(), spot(500), stop(3)), "pickups");
    assert.equal(bookingPath(run(), stop(0), spot(1500)), "pickups");
    assert.equal(bookingPath(run(), stop(0), TELL), "pickups");
    // Seats close when the trip leaves; pick-ups do not.
    assert.equal(bookingPath(running(), stop(2), stop(3)), "pickups");
    assert.equal(bookingPath(oldRun({ bookingOpen: false }), stop(2), stop(3)), null);
    assert.equal(bookingPath(run(), null, stop(3)), null);
    assert.equal(bookingPath(run(), stop(0), null), null);
  });

  it("sends the point on the line, never the place that was tapped", () => {
    const tapped = at(1500, 350);
    const point = offeredPoints({ line: LINE, purpose: "on" }, tapped).points[0]!;
    const body = pickupBody(run(), { kind: "spot", point }, TELL, 2, "request-0001");
    assert.deepEqual(body, {
      runId: 40,
      requestId: "request-0001",
      people: 2,
      pickup: { kind: "spot", lat: point.lat, lon: point.lon },
      dropoff: { kind: "tell_driver" },
    });
    assert.ok(Math.abs(point.lat - tapped.lat) * M_LAT > 340);
    assert.ok(pointAlong(LINE, 1500, point).distanceM < 5);
  });

  it("sends a stop with its key, so a changed stop list is refused", () => {
    const body = pickupBody(running(), stop(2), stop(3), 1, "request-0001");
    assert.deepEqual([body.pickup, body.dropoff], [{ kind: "stop", index: 2, key: "o2" }, { kind: "stop", index: 3, key: "o3" }]);
  });

  it("the review names both places, the people and the cash", () => {
    assert.equal(placeText(run(), LINE, spot(1500)), "between Payanan Road and Luna NHS");
    assert.equal(placeText(run(), LINE, stop(3)), "ASC");
    // A stop got its pin meanwhile, so the same spot now lies in another stretch.
    const moved = { ...LINE, stops: LINE.stops.map((s, i) => (i === 1 ? { ...s, alongM: 1700 } : s)) };
    assert.equal(placeText(run(), moved, spot(1500)), "between Pudtol Market and Payanan Road");
    const text = reviewText({ run: run(), line: LINE, on: spot(1500), off: TELL, people: 2, seats: [], standing: [] });
    assert.deepEqual(text.split("\n"), [
      "Going to Luna · Thu, Dec 24 · 5:30 PM",
      "Get on: between Payanan Road and Luna NHS",
      "Get off: you will tell the driver. Your place is kept until the last stop.",
      "People: 2",
      "Pay the operator in cash on the e-jeep.",
    ]);
    const seats = reviewText({ run: run({ direction: "to_pudtol" }), line: null, on: { ...stop(0), key: "r0" }, off: { ...stop(3), key: "r3" }, people: 1, seats: [4, 5], standing: [1] });
    assert.match(seats, /^Going to Pudtol/);
    assert.match(seats, /\nGet on: ASC\nGet off: Pudtol Market\nSeats: 4, 5\nStanding: S1\n/);
  });
});

describe("the server says no", () => {
  const refusal = (code: string | undefined, more: object = {}, status = 409) =>
    Object.assign(new Error("x"), { status, data: { error: "The server's words.", code, ...more } });
  const next = run({ departureAt: "2026-12-24T00:30:00.000Z" }); // 8:30 AM
  const problem = (error: unknown, over: Partial<Parameters<typeof bookingProblem>[1]> = {}) =>
    bookingProblem(error, { next, on: spot(1500), off: TELL, unanswered: false, ...over });

  it("without an answer the place may be booked; without signal it is not", () => {
    const lost = new TypeError("Network request failed");
    assert.deepEqual(problem(lost, { unanswered: true }), {
      title: "No answer yet",
      message: "The signal may be weak. If your place is booked, it is in My rides, under E-jeep tickets. If not, try again.",
      buttons: [{ label: "E-jeep tickets", step: "tickets" }],
      dot: null,
    });
    assert.deepEqual(problem(lost), {
      title: "Could not confirm your place", message: "No signal. Try again when it's back.", buttons: [], dot: null,
    });
    // The server went away behind the proxy.
    const gone = Object.assign(new Error("HTTP 502"), { status: 502 });
    assert.equal(problem(gone, { unanswered: true }).title, "No answer yet");
    // An answer is an answer, also after a try without one.
    assert.equal(problem(refusal("FULL"), { unanswered: true }).title, "Could not confirm your place");

    const screen = readFileSync(new URL("../components/FixedLoopBookingScreen.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
    const book = screen.slice(screen.indexOf("const book = async () => {"), screen.indexOf("if (run && asking && onMap)"));
    // Read before it is sent; a later try without signal does not undo it.
    assert.ok(book.indexOf("const wasDisconnected = isDeviceDisconnected();") > 0);
    assert.ok(book.indexOf("const wasDisconnected = isDeviceDisconnected();") < book.indexOf("await send(request.current.key)"));
    assert.match(book, /if \(request\.current && mayHaveWorked\(error, wasDisconnected\)\) request\.current\.unanswered = true;/);
    // A refusal says that this same request booked nothing.
    assert.match(book, /if \(request\.current && \(error as \{ status\?: unknown \} \| null\)\?\.status === 409\) request\.current\.unanswered = false;/);
    assert.match(book, /bookingProblem\(error, \{ next: later, on, off, unanswered: request\.current\?\.unanswered === true \}\)/);
    assert.match(book, /Alert\.alert\(problem\.title, problem\.message, \[/);
  });

  it("each code has its words and a way on", () => {
    const rows: [string, string, string[]][] = [
      ["NO_ROAD_LINE", "Pick-up along the road is not ready yet. Choose a stop.", ["stops"]],
      ["STOPS_CHANGED", "The route changed. Check your spot again.", ["start_over"]],
      ["ALREADY_PASSED", "The e-jeep has already passed there. Choose a spot ahead, or the next trip.", ["pick_again", "next_trip"]],
      ["WRONG_WAY", "This trip goes the other way.", ["other_way"]],
      ["FULL", "The e-jeep is full. Next trip leaves at 8:30 AM.", ["next_trip", "choose_trip"]],
      ["PICKUP_CLOSED", "This trip is closed. Choose another.", ["choose_trip"]],
      ["ALREADY_BOOKED", "You already have a place on this trip.", ["ticket"]],
    ];
    for (const [code, message, steps] of rows) {
      const p = problem(refusal(code));
      assert.equal(p.message, message, code);
      assert.deepEqual(p.buttons.map((b) => b.step), steps, code);
      assert.equal(p.dot, null);
    }
    assert.equal(problem(refusal("WRONG_WAY")).buttons[0]!.label, "See trips going there");
    assert.equal(problem(refusal("FULL")).buttons[0]!.label, "Use the 8:30 AM trip");
  });

  it("no later trip: does not promise one", () => {
    assert.equal(problem(refusal("FULL"), { next: null }).message, "The e-jeep is full.");
    assert.deepEqual(problem(refusal("FULL"), { next: null }).buttons.map((b) => b.step), ["choose_trip"]);
    assert.deepEqual(problem(refusal("ALREADY_PASSED"), { next: null }).buttons.map((b) => b.step), ["pick_again", "choose_trip"]);
  });

  it("too far from the route: the right dot moves to the nearest place", () => {
    const [on, off] = [spot(500), spot(2500)];
    const nearestTo = (east: number, north: number) => ({ nearest: { ...at(east, north), distanceM: north } });
    const first = problem(refusal("TOO_FAR_FROM_ROUTE", nearestTo(500, 180)), { on, off });
    assert.equal(first.message, "We moved the dot onto the route. Check it.");
    assert.deepEqual(first.dot, { purpose: "on", point: at(500, 180) });
    assert.equal(problem(refusal("TOO_FAR_FROM_ROUTE", nearestTo(2500, 220)), { on, off }).dot?.purpose, "off");
    assert.equal(problem(refusal("TOO_FAR_FROM_ROUTE", nearestTo(2500, 220)), { on: stop(0), off }).dot?.purpose, "off");
    // No nearest place in the answer: choose again.
    assert.equal(problem(refusal("TOO_FAR_FROM_ROUTE"), { on, off }).message, "The route changed. Check your spot again.");
  });

  it("no signal, too many tries, and refusals from an old server", () => {
    assert.equal(problem(new TypeError("Network request failed")).message, "No signal. Try again when it's back.");
    setDeviceOffline(true);
    assert.equal(problem(refusal("FULL")).message, "No signal. Try again when it's back.");
    setDeviceOffline(false);
    assert.equal(problem(refusal(undefined, {}, 429)).message, "Too many tries. Wait a minute, then try again.");
    const old = problem(refusal(undefined));
    assert.equal(old.message, "The server's words.");
    assert.deepEqual(old.buttons.map((b) => b.step), ["tickets"]);
  });
});

it("the e-jeep's place is known only from a new answer", () => {
  const answer = { offline: false, isError: false, dataUpdatedAt: NOW - 60_000 };
  // With the live stream the app asks once a minute.
  assert.equal(positionKnown(answer, NOW), true);
  assert.equal(positionKnown({ ...answer, dataUpdatedAt: NOW + 5_000 }, NOW), true);
  // A dead connection gives no error for a long time.
  assert.equal(positionKnown({ ...answer, dataUpdatedAt: NOW - 95_000 }, NOW), false);
  assert.equal(positionKnown({ ...answer, offline: true }, NOW), false);
  assert.equal(positionKnown({ ...answer, isError: true }, NOW), false);
});

it("a ticket that can still be ridden with is open", () => {
  for (const status of ["confirmed", "boarded"] as const) assert.equal(ticketStillOpen(status), true, status);
  for (const status of ["cancelled", "no_show", "completed"] as const) assert.equal(ticketStillOpen(status), false, status);
});

it("the e-jeep on the map", () => {
  assert.equal(ejeepPin(service(running())), null);
  const pin = ejeepPin(service(running(), at(0, 0)))!;
  assert.deepEqual([pin.kind, pin.label, pin.latitude], ["ejeep", "E-jeep", ORIGIN.lat]);
});

describe("the e-jeep screens", () => {
  // Source checks: these screens need React Native, which node cannot load.
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const screen = read("../components/FixedLoopBookingScreen.tsx");
  const card = read("../components/FixedLoopVehicleCard.tsx");

  it("the route passes on what Home sends", () => {
    const route = read("../app/ejeep.tsx");
    assert.match(route, /useLocalSearchParams/);
    assert.match(route, /start=\{ejeepStart\(params\)\}/);
  });

  it("the flow has the five questions, and the picker for both places", () => {
    for (const title of ["Where are you heading?", "Date and time", "Where will you get on?", "Where will you get off?", "Your seat", "How many people?"]) {
      assert.ok(screen.includes(`title="${title}"`), title);
    }
    assert.match(screen, /<RoutePointPicker/);
    assert.match(screen, /createFixedLoopPickup\(pickupBody\(/);
    assert.match(screen, /directionTown\(|DIRECTIONS\.map/);
    assert.match(screen, /\{CASH_COPY\}/);
    assert.match(screen, /onTellDriver=/);
  });

  it("one booking at a time, and the same request id for a retry", () => {
    assert.match(screen, /if \(sendingRef\.current\) return;/);
    assert.match(screen, /answerWithin\(/);
    assert.match(screen, /request\.current\?\.fingerprint !== fingerprint/);
  });

  it("booking again after a cancel makes a new booking, it does not open the cancelled ticket", () => {
    const book = screen.match(/const book = async [\s\S]*?\n  \};/)?.[0] ?? "";
    assert.match(
      book,
      /if \(!ticketStillOpen\(reservation\.status\)\) \{[^}]*request\.current = \{ fingerprint, key: bookingRequestId\(\) \};\s*\(\{ reservation \} = await send\(request\.current\.key\)\);\s*\}/,
    );
    assert.ok(book.indexOf("ticketStillOpen(") < book.indexOf("request.current = null;"), "checked before the id is dropped");
  });

  it("'See my ticket' shows that it is busy, and a second tap opens nothing twice", () => {
    const open = screen.match(/const openTicketFor = async [\s\S]*?\n  \};/)?.[0] ?? "";
    assert.match(open, /if \(sendingRef\.current\) return;\s*sendingRef\.current = true;\s*setSending\(true\);[\s\S]*answerWithin\(listMyFixedLoopReservations/);
    assert.match(open, /sendingRef\.current = false;\s*if \(!mounted\.current\) return;\s*setSending\(false\);/);
    assert.match(screen, /loading=\{sending\}/);
  });

  it("the stop list and back to the map keeps the dot that was tapped", () => {
    assert.match(screen, /onChooseStop=\{\(dot\) => \{[\s\S]*?setAsking\(\{ \.\.\.asking, how: "stops", notice: null, initial: dot \?\? asking\.initial \}\);/);
    const picker = read("../components/RoutePointPicker.tsx");
    assert.match(picker, /onChooseStop\(tapped && \{ latitude: tapped\.lat, longitude: tapped\.lon \}\)/);
  });

  it("never draws the e-jeep where it was before the signal went", () => {
    assert.match(screen, /noPosition = !positionKnown\(\{ offline, isError: fleet\.isError, dataUpdatedAt: fleet\.dataUpdatedAt \}, nowMs\)/);
    assert.match(screen, /noPosition \? \{ \.\.\.latest, location: null \}/);
    // The clock moves on by itself, so an old answer is noticed.
    assert.match(screen, /setInterval\(\(\) => setNowMs\(Date\.now\(\)\), 30_000\)/);
  });

  it("without a new answer the card does not blame the driver or show an old state", () => {
    assert.match(screen, /<FixedLoopVehicleCard [^>]*noUpdate=\{noPosition\}/);
    assert.match(card, /label=\{noUpdate \? "No update" : /);
    assert.match(card, /noUpdate\s*\? "Can't update where the e-jeep is right now\./);
  });

  it("no answer yet is never shown as 'no service' or 'no departures'", () => {
    assert.match(screen, /!service \? \(\s*fleet\.isError \|\| !fleet\.data \? \(\s*<ErrorState/);
    // And a list the phone has stays when the next question gets no answer.
    assert.match(screen, /\) : !runs \? \(\s*<ErrorState/);
  });

  it("a double tap does not answer the next question too", () => {
    const ask = screen.match(/const ask = [\s\S]*?\n  \};/)?.[0] ?? "";
    assert.match(ask, /askedAt\.current = performance\.now\(\);/);
    assert.match(screen, /if \(!asking \|\| !run \|\| performance\.now\(\) - askedAt\.current < TAP_GUARD_MS\) return;/);
    // "Choose a stop instead" opens a list of stops under the same finger.
    const stops = screen.match(/onChooseStop=\{\(dot\) => \{[\s\S]*?\n        \}\}/)?.[0] ?? "";
    assert.match(stops, /askedAt\.current = performance\.now\(\);\s*setAsking\(/);
  });

  it("a new day drops the old trip with its places and its open question", () => {
    assert.match(screen, /if \(date < today\) \{\s*setDate\(today\);\s*leaveTrip\(\);\s*\}/);
  });

  it("'Use the 10:30 AM trip' keeps the places, also a stop that the first e-jeep passed", () => {
    const next = screen.match(/case "next_trip":[\s\S]*?case "choose_trip":/)?.[0] ?? "";
    assert.match(next, /setOn\(on\);\s*setOff\(off\);\s*setNotice\(null\);\s*return setPicked\(later\);/);
  });

  it("where they get on is drawn only when it is really known", () => {
    // The trip can have fewer stops than a moment ago.
    assert.match(screen, /showGetOn=\{on\?\.kind !== "stop" \|\| line!\.stops\[on\.index\]\?\.pinned === true\}/);
    assert.equal(alongOf({ ...LINE, stops: LINE.stops.slice(0, 2) }, stop(3)), 1000);
  });

  it("the number of seats that was chosen stays the number of people", () => {
    assert.match(screen, /if \(placeCount > 0\) setPeople\(Math\.min\(MAX_PEOPLE, placeCount\)\);/);
  });

  it("the card's map is the shared map with the loop in the e-jeep's colour and a recenter button", () => {
    assert.match(card, /<AppMap\b/);
    assert.doesNotMatch(card, /RouteMap/);
    assert.match(card, /homeLines\(routes, view\)/);
    assert.match(card, /homeStops\(routes, view\)/);
    assert.match(card, /onRecenter=/);
    assert.match(card, /type: "follow"/);
  });

  it("no truck anywhere: an e-jeep is a jeepney", () => {
    for (const [name, source] of Object.entries({ screen, card, state: read("../components/ui/StateView.tsx") })) {
      assert.doesNotMatch(source, /truck/, name);
    }
    assert.match(screen, /icon="jeepney"/);
    assert.match(card, /vehicleIconName\(\{ serviceClass: "ejeep" \}\)/);
  });
});
