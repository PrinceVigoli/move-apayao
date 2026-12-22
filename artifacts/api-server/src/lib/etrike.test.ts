import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceProgress, CreateEtrikeRouteBody, directionLabels, dutySessionAction, etaSecondsTo, fallbackLeg,
  ReplaceEtrikeStopsBody, UpdateEtrikeRouteBody, vehicleEtas,
} from "./etrike";

// Out-and-back route with twins 32 m apart: legs A→B 120, B→C 120, C→D 180, D→C' 180, C'→B' 120, B'→A 120 (840 s loop).
const N = (p: { lat: number; lon: number }, m: number) => ({ lat: p.lat + m / 111_195, lon: p.lon });
const stop = (id: number, name: string, lat: number, lon: number, isEnd: boolean, leg: number) =>
  ({ id, name, lat, lon, isEnd, legSecondsToNext: leg, legMetersToNext: leg * 5 });
const S = [stop(1, "A", 18.0, 121.0, true, 120), stop(2, "B", 18.01, 121.0, false, 120), stop(3, "C", 18.02, 121.0, false, 180),
  stop(4, "D", 18.03, 121.0, true, 180), stop(5, "C'", 18.02, 121.0003, false, 120), stop(6, "B'", 18.01, 121.0003, false, 120)];
const R = { id: 9, stopsVersion: 3 };
const at = (lastStopId: number, ms: number) => ({ routeId: 9, stopsVersion: 3, lastStopId, lastStopAtMs: ms });

test("direction labels follow the marked ends, else the last stop", () => {
  assert.deepEqual([...directionLabels(S).values()], ["towards D", "towards D", "towards D", "towards A", "towards A", "towards A"]);
  assert.deepEqual(new Set(directionLabels(S.map((s) => ({ ...s, isEnd: false }))).values()), new Set(["towards B'"]));
});
test("fallback leg is straight line x1.3 at 20 km/h", () => {
  assert.deepEqual(fallbackLeg({ lat: 18, lon: 121 }, { lat: 18.01, lon: 121 }), { meters: 1446, seconds: 260 });
});
test("a fresh start reaches the nearest stop within 60 m and serves only an unambiguous one", () => {
  assert.deepEqual(advanceProgress(null, R, S, N(S[0], 59), 0), { progress: at(1, 0), reachedStopId: 1, serve: true });
  assert.equal(advanceProgress(null, R, S, N(S[0], -61), 0).reachedStopId, null);
  assert.deepEqual(advanceProgress(null, R, S, S[1], 0), { progress: at(2, 0), reachedStopId: 2, serve: false });
});
test("look-ahead reaches only the next two stops", () => {
  assert.equal(advanceProgress(at(1, 0), R, S, S[2], 60_000).reachedStopId, 3);   // B skipped, C is A+2
  assert.equal(advanceProgress(at(1, 0), R, S, S[3], 60_000).reachedStopId, null); // D is A+3
});
test("dwelling at a stop never reaches its twin", () => {
  assert.equal(advanceProgress(at(3, 0), R, S, N(S[2], 10), 60_000).reachedStopId, null); // C' is 32 m away and in look-ahead
  assert.equal(advanceProgress(at(4, 0), R, S, S[4], 60_000).reachedStopId, 5);            // after D, C' counts
});
// P and Q are 40 m apart: R15's zod refine refuses such a pair, so the admin site never produces it. The test pins
// advanceProgress for stops that reach the DB another way (SQL fixtures, data saved before R15).
test("dwelling still reaches the very next stop when it is close", () => {
  const P = stop(11, "P", 18.1, 121.0, true, 60), Q = { ...stop(12, "Q", 0, 0, false, 60), ...N(P, 40) },
    F = stop(13, "F", 18.11, 121.0, false, 120);
  assert.equal(advanceProgress(at(11, 0), R, [P, Q, F], N(P, 45), 30_000).reachedStopId, 12); // 45 m from P, 5 m from Q
});
test("ten minutes without a stop, or new stops, start afresh", () => {
  assert.equal(advanceProgress(at(1, 0), R, S, S[3], 600_001).reachedStopId, 4);
  assert.equal(advanceProgress({ ...at(1, 0), stopsVersion: 2 }, R, S, S[3], 1).reachedStopId, 4);
});
test("ETA sums legs from the last stop, minus time on the leg, at least a minute", () => {
  const p = at(2, 0);
  assert.equal(etaSecondsTo(S, p, 3, 30_000), 90);
  assert.equal(etaSecondsTo(S, p, 4, 30_000), 270);
  assert.equal(etaSecondsTo(S, p, 1, 30_000), 690);
  assert.equal(etaSecondsTo(S, p, 2, 30_000), 810);
  assert.equal(etaSecondsTo(S, p, 3, 115_000), 60);
  const noLegs = S.map((s) => ({ ...s, legSecondsToNext: null }));
  assert.equal(etaSecondsTo(noLegs, at(1, 0), 2, 0), fallbackLeg(S[0], S[1]).seconds);
  assert.equal(vehicleEtas(S, null, R, 0).length, 0);
  assert.equal(vehicleEtas(S, p, R, 30_000).length, 6);
  assert.equal(vehicleEtas(S, p, R, 600_001).length, 0);
});
test("duty session decision", () => {
  const on = { onShift: true, serviceClass: "etrike", assignedRouteId: 9, openSessionRouteId: null };
  assert.equal(dutySessionAction(on), "open");
  assert.equal(dutySessionAction({ ...on, openSessionRouteId: 9 }), "none");
  assert.equal(dutySessionAction({ ...on, openSessionRouteId: 8 }), "reopen");
  assert.equal(dutySessionAction({ ...on, onShift: false, openSessionRouteId: 9 }), "close");
  assert.equal(dutySessionAction({ ...on, assignedRouteId: null, openSessionRouteId: 9 }), "close");
  assert.equal(dutySessionAction({ ...on, serviceClass: "ctrike" }), "none");
});
test("stop and route bodies", () => {
  const ok = { name: "Market", lat: 18.2, lon: 121.1, isEnd: false };
  const ok2 = { ...ok, name: "School", lat: 18.21 };                               // ~1.1 km from ok
  const many = Array.from({ length: 41 }, (_, i) => ({ ...ok, name: `S${i}`, lat: 17.6 + i * 0.01 }));
  assert.equal(ReplaceEtrikeStopsBody.safeParse({ expectedVersion: 1, stops: [ok] }).success, false);
  assert.equal(ReplaceEtrikeStopsBody.safeParse({ expectedVersion: 1, stops: many.slice(0, 40) }).success, true);
  assert.equal(ReplaceEtrikeStopsBody.safeParse({ expectedVersion: 1, stops: many }).success, false);
  assert.equal(ReplaceEtrikeStopsBody.safeParse({ expectedVersion: 1, stops: [ok, { ...ok, lat: 19 }] }).success, false);
  assert.equal(ReplaceEtrikeStopsBody.safeParse({ expectedVersion: 1, stops: [{ ...ok, id: 4 }, { ...ok2, id: 4 }] }).success, false);
  const withId = CreateEtrikeRouteBody.safeParse({ name: "R", fare: 15, stops: [{ ...ok, id: 1 }, ok2] });
  assert.equal(withId.success, true); assert.ok(withId.success && !("id" in withId.data.stops[0]));
  assert.equal(CreateEtrikeRouteBody.safeParse({ name: "R", fare: 15, stops: [ok, ok2], extra: 1 }).success, false);
  assert.equal(CreateEtrikeRouteBody.safeParse({ name: "R", fare: 15, municipality: "Manila", stops: [ok, ok2] }).success, false);
});
test("route fares are more than 0, at most 1000, with at most 2 decimals", () => {
  const ok = { name: "Market", lat: 18.2, lon: 121.1, isEnd: false }, ok2 = { ...ok, name: "School", lat: 18.21 };
  const fare = (f: number) => CreateEtrikeRouteBody.safeParse({ name: "R", fare: f, stops: [ok, ok2] }).success;
  assert.deepEqual([fare(0), fare(-2), fare(15.555), fare(1000.01)], [false, false, false, false]);
  assert.deepEqual([fare(0.01), fare(15.5), fare(1000)], [true, true, true]);
  assert.equal(UpdateEtrikeRouteBody.safeParse({ fare: 0 }).success, false);
});
test("route updates accept null to clear description and municipality", () => {
  const u = UpdateEtrikeRouteBody.safeParse({ description: null, municipality: null });
  assert.equal(u.success, true); assert.deepEqual(u.success && u.data, { description: null, municipality: null });
  assert.equal(UpdateEtrikeRouteBody.safeParse({ name: null }).success, false);
  assert.equal(UpdateEtrikeRouteBody.safeParse({ municipality: "Manila" }).success, false);
});
test("stops within 60 m of the stop before, or of stop 1 at the end, are refused (R15)", () => {
  const a = { name: "A", lat: 18.3, lon: 121.3, isEnd: false };
  const near = (p: typeof a, name: string, m: number) => ({ ...p, name, lat: p.lat + m / 111_195 });
  const b = near(a, "B", 1000), c = near(a, "C", 2000);
  const parse = (stops: typeof a[]) => ReplaceEtrikeStopsBody.safeParse({ expectedVersion: 1, stops }).success;
  assert.equal(parse([a, b, c]), true);
  assert.equal(parse([a, near(a, "A2", 44), c]), false);                        // consecutive pair 44 m apart
  assert.equal(parse([a, b, c, near(a, "A return", 44)]), false);              // last stop 44 m from stop 1
  assert.equal(parse([a, b, c, near(b, "B return", 30), near(a, "A far", 500)]), true); // out-and-back twin, not adjacent
  assert.equal(CreateEtrikeRouteBody.safeParse({ name: "R", fare: 15, stops: [a, near(a, "A2", 44)] }).success, false);
});
