import assert from "node:assert/strict";
import test from "node:test";
import type { FixedLoopStop } from "@workspace/db";
import { ALL_STOPS, polylineOf, savedLoop, type Place, type StopKey } from "./fixtures/saved-loop";
import { FixedLoopError, placeLabel, rideTitle } from "./fixed-loop";
import { CreatePickupBody, planJourney, type JourneyRun } from "./fixed-loop-pickups";
import { lineForStops, splitSavedLoop } from "./road-line";

/**
 * Release 2, contract 4.4: which stretch of road a point is on, and when a
 * point or a stop is refused. The way out goes 2 km north from the market,
 * north-east to Luna NHS, along the north to the bend, and down to ASC: 12.4 km.
 */
const loop = savedLoop({ lat: 18.2, lon: 121.4 });
const at = loop.at;
const line = (() => {
  const { outboundStops, returnStops } = loop.stops(ALL_STOPS);
  return splitSavedLoop(loop.polyline, outboundStops, returnStops)!.outbound;
})();

type Pick = { kind: "stop"; index: number; key?: string };
const stop = (index: number, key?: string): Pick => ({ kind: "stop", index, key });
const spot = (place: Place) => ({ kind: "spot" as const, ...place });
const tell = { kind: "tell_driver" as const };

/** A trip to ASC. `at` is where the e-jeep is by GPS. */
function trip(options: { pinned?: readonly StopKey[]; status?: string; current?: number; at?: Place; hasLine?: boolean } = {}) {
  const stops: FixedLoopStop[] = loop.stops(options.pinned ?? ALL_STOPS).outboundStops;
  const run: JourneyRun = { stops, status: options.status ?? "scheduled", currentStopIndex: options.current ?? 0 };
  const road = options.hasLine === false ? null : lineForStops(line, stops);
  const plan = (pickup: any, dropoff: any) => planJourney(run, road, pickup, dropoff, options.at ?? null);
  return {
    plan,
    /** [pickup index, drop-off index]: the place is held for the stretches between them. */
    held: (pickup: any, dropoff: any) => { const j = plan(pickup, dropoff); return [j.pickupIndex, j.dropoffIndex]; },
    refused: (pickup: any, dropoff: any, code: string | undefined, status = 409) => {
      let error: unknown;
      try { plan(pickup, dropoff); } catch (thrown) { error = thrown; }
      assert.ok(error instanceof FixedLoopError, `expected ${code}, got ${error ?? "a booking"}`);
      assert.deepEqual([error.status, error.code], [status, code]);
      return error;
    },
    label: (pickup: any, dropoff: any) => {
      const journey = plan(pickup, dropoff);
      return [placeLabel(stops, journey, "pickup"), placeLabel(stops, journey, "dropoff")];
    },
    title: (pickup: any, dropoff: any) => rideTitle(stops, plan(pickup, dropoff)),
  };
}
/** Only the Capitol and ASC have pins, as in production: Dagupan and Luna are guessed at 3.9 and 7.9 km, but are at 1.0 and 5.2. */
const TWO_PINS = ["capitol", "asc"] as const;

test("a point holds its own stretch of road; a drop-off point holds to the end of its stretch", () => {
  const t = trip();
  // Between Luna NHS (2) and the Capitol (3), then between the Capitol and ASC (4).
  assert.deepEqual(t.held(spot(at(3000, 5500)), stop(4)), [2, 4]);
  assert.deepEqual(t.held(spot(at(3000, 5500)), spot(at(7700, 5100))), [2, 4]);
  assert.deepEqual(t.held(stop(0), spot(at(3000, 5500))), [0, 3]);
  assert.deepEqual(t.held(spot(at(0, 300)), spot(at(0, 700))), [0, 1], "both in the same stretch");
  assert.deepEqual(t.held(spot(at(0, 300)), tell), [0, 4], "I'll tell the driver: held to the last stop");
  assert.deepEqual(t.held(stop(1), stop(3)), [1, 3]);
});

test("99 m from the road is on the route, 101 m is not and gets the nearest point; the point on the road is kept", () => {
  const t = trip();
  const journey = t.plan(spot(at(99, 500)), spot(at(-99, 1500)));
  assert.deepEqual([journey.pickupKind, journey.dropoffKind], ["spot", "spot"]);
  // The point on the road, never the point that was sent.
  assert.ok(Math.abs(journey.pickupLon! - at(0, 500).lon) < 2e-5 && Math.abs(journey.pickupLat! - at(0, 500).lat) < 2e-5);
  assert.ok(Math.abs(journey.dropoffLon! - at(0, 1500).lon) < 2e-5);
  assert.ok(Math.abs(journey.pickupMeasureM! - 500) < 2);
  for (const [pickup, dropoff, y] of [[spot(at(101.5, 500)), stop(4), 500], [stop(0), spot(at(-101.5, 1500)), 1500]] as const) {
    const { extra } = t.refused(pickup, dropoff, "TOO_FAR_FROM_ROUTE");
    const nearest = extra!.nearest as Place & { distanceM: number };
    assert.deepEqual(Object.keys(nearest).sort(), ["distanceM", "lat", "lon"]);
    assert.ok(Math.abs(nearest.distanceM - 101.5) < 1, String(nearest.distanceM));
    assert.ok(Math.abs(nearest.lat - at(0, y).lat) < 2e-5 && Math.abs(nearest.lon - at(0, y).lon) < 2e-5);
  }
});

test("a drop-off that is not at least 50 m after the pickup: the trip goes the other way", () => {
  const t = trip();
  t.refused(spot(at(0, 700)), spot(at(0, 300)), "WRONG_WAY");
  t.refused(spot(at(0, 500)), spot(at(0, 545)), "WRONG_WAY");
  assert.deepEqual(t.held(spot(at(0, 500)), spot(at(0, 555))), [0, 1]);
  t.refused(spot(at(3000, 5500)), stop(2), "WRONG_WAY");
  t.refused(spot(at(0, 970)), stop(1), "WRONG_WAY");
  t.refused(stop(2), spot(at(0, 500)), "WRONG_WAY");
  for (const [from, to] of [[2, 2], [3, 1], [1, 0]] as const) t.refused(stop(from), stop(to), "WRONG_WAY");
  // The trip ends at ASC, so nobody can get on there.
  for (const pickup of [stop(4), spot(at(8000, 5000))]) t.refused(pickup, tell, "WRONG_WAY");
  t.refused(stop(4), spot(at(8000, 5000)), "WRONG_WAY");
});

test("without a line only stops can be chosen", () => {
  const t = trip({ hasLine: false });
  t.refused(spot(at(0, 500)), stop(4), "NO_ROAD_LINE");
  t.refused(stop(0), spot(at(0, 500)), "NO_ROAD_LINE");
  assert.deepEqual(t.held(stop(0), stop(4)), [0, 4]);
  assert.deepEqual(t.held(stop(1), tell), [1, 4]);
  assert.equal(t.plan(stop(1), tell).pickupMeasureM, null);
});

test("a stop that is not in the list is a bad request; another stop at that number means the stops changed", () => {
  const t = trip();
  t.refused(stop(5), tell, undefined, 400);
  t.refused(stop(0), stop(9), undefined, 400);
  t.refused(stop(1, "luna_nhs"), tell, "STOPS_CHANGED");
  t.refused(stop(0), stop(9, "asc"), "STOPS_CHANGED");
  assert.deepEqual(t.held(stop(1, "dagupan_gym"), stop(4, "asc")), [1, 4]);
});

test("a running trip with a fix: behind is more than 100 m behind the e-jeep, and nothing else", () => {
  // The driver has not tapped a stop since the market.
  const t = trip({ status: "on_route", current: 0, at: at(10, 1500) });
  assert.deepEqual(t.held(spot(at(0, 1402)), stop(4)), [1, 4]);
  t.refused(spot(at(0, 1398)), stop(4), "ALREADY_PASSED");
  // Dagupan Gym is still "ahead" by the driver's taps, but 500 m behind the e-jeep.
  t.refused(stop(1), stop(4), "ALREADY_PASSED");
  assert.deepEqual(t.held(stop(2), stop(4)), [2, 4]);
  t.refused(stop(0), stop(4), "ALREADY_PASSED");
});

test("a running trip without a fix: behind is before the last pinned stop that was reached", () => {
  for (const vehicle of [undefined, at(300, 1500)]) {
    const t = trip({ status: "on_route", current: 1, at: vehicle });
    t.refused(spot(at(0, 900)), stop(4), "ALREADY_PASSED");
    assert.deepEqual(t.held(spot(at(0, 1100)), stop(4)), [1, 4]);
    assert.deepEqual(t.held(spot(at(0, 1000)), stop(4)), [1, 4], "at the stop itself");
  }
});

test("a stop without a pin never refuses a good spot, with and without a fix", () => {
  // The e-jeep has reached Luna NHS (5.2 km, guessed at 7.9). The passenger stands at 6.0 km, ahead of it.
  for (const vehicle of [undefined, at(1000, 5010)]) {
    const t = trip({ pinned: TWO_PINS, status: "on_route", current: 2, at: vehicle });
    const ahead = spot(at(1800, 5200));
    assert.deepEqual(t.held(ahead, stop(4)), [2, 4], "guessed in stretch 1, raised to the e-jeep's stop");
    // The drop-off index goes up with it, or the table would refuse the row.
    assert.deepEqual(t.held(ahead, spot(at(2600, 5400))), [2, 3]);
    assert.deepEqual(t.held(ahead, tell), [2, 4]);
    assert.deepEqual(t.label(ahead, spot(at(2600, 5400))), ["Before Apayao Provincial Capitol", "Before Apayao Provincial Capitol"]);
    // Reached by the driver's own count.
    t.refused(ahead, stop(2), "WRONG_WAY");
    t.refused(stop(2), stop(4), "ALREADY_PASSED");
  }
  // With no pinned stop reached and no fix, nothing is known to be behind.
  const blind = trip({ pinned: TWO_PINS, status: "on_route", current: 2 });
  assert.deepEqual(blind.held(spot(at(0, 100)), stop(4)), [2, 4]);
  // With a fix, the point behind the e-jeep is refused all the same.
  trip({ pinned: TWO_PINS, status: "on_route", current: 2, at: at(1000, 5010) }).refused(spot(at(0, 100)), stop(4), "ALREADY_PASSED");
});

test("a guessed stop next to a point: refused only when its pinned neighbours prove the wrong order", () => {
  const t = trip({ pinned: TWO_PINS });
  // Luna NHS is guessed at 7.9 km. A point at 9 km may be before it, for all the server knows.
  assert.deepEqual(t.held(spot(at(4000, 5750)), stop(2)), [1, 2]);
  // A point past the Capitol is not.
  t.refused(spot(at(7700, 5100)), stop(2), "WRONG_WAY");
  assert.deepEqual(t.held(stop(2), spot(at(3000, 5500))), [2, 3]);
  // From the market, guessed at the start of the line.
  assert.deepEqual(t.held(stop(0), spot(at(0, 500))), [0, 1]);
});

test("a running trip: a stop without a pin is behind when the next pin is, and nobody gets off behind the e-jeep", () => {
  // The driver has tapped no stop yet, but the e-jeep is past the Capitol.
  const past = trip({ pinned: TWO_PINS, status: "on_route", current: 0, at: at(7700, 5100) });
  for (const index of [1, 2, 3]) past.refused(stop(index), tell, "ALREADY_PASSED");
  // Before the Capitol nobody knows where the stops without a pin are.
  const before = trip({ pinned: TWO_PINS, status: "on_route", current: 0, at: at(3000, 5500) });
  assert.deepEqual(before.held(stop(2), stop(4)), [2, 4]);
  before.refused(stop(1), spot(at(0, 500)), "WRONG_WAY");
  before.refused(stop(2), spot(at(1800, 5200)), "WRONG_WAY");
  assert.deepEqual(before.held(stop(2), spot(at(4000, 5750))), [2, 3]);
  // Without a position nothing is known to be behind.
  assert.deepEqual(trip({ pinned: TWO_PINS, status: "on_route", current: 0 }).held(stop(1), spot(at(0, 500))), [1, 2]);
});

test("the driver tapped a stop too early: the e-jeep's position decides, and the index never goes below the tapped stop", () => {
  const t = trip({ status: "on_route", current: 3, at: at(0, 1500) });
  assert.deepEqual(t.held(spot(at(3000, 5500)), tell), [3, 4]);
  assert.deepEqual(t.held(spot(at(3000, 5500)), spot(at(4000, 5750))), [3, 4]);
  t.refused(spot(at(3000, 5500)), stop(3), "WRONG_WAY");
  t.refused(stop(2), stop(4), "ALREADY_PASSED");
});

test("labels name the nearest stops that have a pin", () => {
  const all = trip();
  assert.deepEqual(all.label(spot(at(0, 1500)), spot(at(7700, 5100))),
    ["Between Dagupan Gym and Luna NHS", "Between Apayao Provincial Capitol and Apayao State College"]);
  assert.deepEqual(all.label(stop(1), tell), ["Dagupan Gym", "Anywhere (passenger tells the driver)"]);
  const two = trip({ pinned: TWO_PINS });
  assert.deepEqual(two.label(spot(at(0, 1500)), spot(at(7700, 5100))),
    ["Before Apayao Provincial Capitol", "Between Apayao Provincial Capitol and Apayao State College"]);
  assert.deepEqual(two.label(stop(1), stop(4)), ["Dagupan Gym", "Apayao State College"], "a chosen stop keeps its name");
  const market = trip({ pinned: ["pudtol_market"] });
  assert.deepEqual(market.label(spot(at(0, 1500)), spot(at(7700, 5100))), ["After Pudtol Public Market", "After Pudtol Public Market"]);
  const none = trip({ pinned: [] });
  assert.deepEqual(none.label(spot(at(0, 1500)), stop(4)), ["On the route", "Apayao State College"]);
});

test("the ride in one line, for the rating question: a sentence, and nothing where nobody knows", () => {
  const all = trip();
  assert.equal(all.title(stop(0), stop(2)), "E-jeep: Pudtol Public Market to Luna NHS");
  assert.equal(all.title(stop(0), spot(at(7700, 5100))), "E-jeep: Pudtol Public Market to between Apayao Provincial Capitol and Apayao State College");
  assert.equal(all.title(spot(at(0, 1500)), stop(4)), "E-jeep: Between Dagupan Gym and Luna NHS to Apayao State College");
  assert.equal(all.title(stop(1), tell), "E-jeep: got on at Dagupan Gym");
  assert.equal(all.title(spot(at(0, 1500)), tell), "E-jeep: got on between Dagupan Gym and Luna NHS");
});

test("a road driven twice: the first pass ahead of the e-jeep", () => {
  // Out along a side road and back again, then on: 0-1000 north, 1000-1500 east, back 1500-2000, then north to 4000.
  const road = [at(0, 0), at(0, 1000), at(500, 1000), at(0, 1000.01), at(0, 3000)];
  const stops: FixedLoopStop[] = [{ key: "a", name: "A", ...at(0, 0) }, { key: "b", name: "B", ...at(500, 1000) }, { key: "c", name: "C", ...at(0, 3000) }];
  const twice = lineForStops({ polyline: polylineOf(road), lengthM: 4000 }, stops);
  const side = spot(at(200, 1000));
  const measure = (current: number, vehicle: Place | null) =>
    planJourney({ stops, status: "on_route", currentStopIndex: current }, twice, side, stop(2) as any, vehicle).pickupMeasureM!;
  assert.ok(Math.abs(measure(0, at(0, 500)) - 1200) < 5, "on the way out");
  assert.ok(Math.abs(measure(1, null) - 1800) < 5, "B is reached: on the way back");
  assert.ok(Math.abs(measure(1, at(450, 1000)) - 1800) < 5);
  // Down the side road and back in one ride.
  const there = planJourney({ stops, status: "scheduled", currentStopIndex: 0 }, twice, side, spot(at(100, 1000)), null);
  assert.deepEqual([there.pickupIndex, there.dropoffIndex], [0, 2]);
});

test("the request body: 1 to 10 people, a point is a pair of real numbers, no telling the driver where to be picked up", () => {
  const body = { runId: 1, requestId: "request-0001", pickup: spot(at(0, 0)), dropoff: tell };
  assert.equal(CreatePickupBody.parse(body).people, 1);
  for (const bad of [
    { people: 0 }, { people: 11 }, { people: 1.5 }, { runId: 0 }, { runId: 3_000_000_000 }, { requestId: "short" }, { requestId: "x".repeat(101) },
    { pickup: tell }, { pickup: { kind: "spot", lat: 91, lon: 121 } }, { pickup: { kind: "spot", lat: 18 } }, { dropoff: undefined },
    { pickup: { kind: "stop", index: -1 } }, { pickup: { kind: "stop", index: 1.5 } }, { dropoff: { kind: "stop" } },
  ]) assert.equal(CreatePickupBody.safeParse({ ...body, ...bad }).success, false, JSON.stringify(bad));
  assert.equal(CreatePickupBody.safeParse({ ...body, dropoff: { kind: "stop", index: 3, key: "asc" }, more: 1 }).success, true);
});
