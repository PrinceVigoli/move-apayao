import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceProgress, CreateEtrikeRouteBody, CreateEtrikeWaitBody, directionLabels, directionOptions, dutySessionAction, etaSecondsTo, etaToSpot, fallbackLeg,
  loopLine, ReplaceEtrikeStopsBody, type EtrikeProgress, spotLabel, spotsOnLoop, UpdateEtrikeRouteBody, vehicleEtas, waitEndedText, wentPast,
} from "./etrike";
import { builtLine } from "./road-line";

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
  const { progress: { openWay, ...progress }, ...beside } = advanceProgress(null, R, S, S[1], 0);
  const here = { lat: S[1].lat, lon: S[1].lon };
  assert.deepEqual({ progress, ...beside }, { progress: { ...at(2, 0), unsure: true, startedAt: { ...here, nearMs: 0, atMs: 0 } }, reachedStopId: 2, serve: false });
  assert.equal(openWay?.lastStopId, 6, "perhaps they are at the stop across the road, on the way to A");
});
test("which way an e-trike goes stays unsure until its next stop: then who waited at the first one is served, too", () => {
  const startedAt = { lat: S[1].lat, lon: S[1].lon, nearMs: 0, atMs: 0 };
  const unsure = { ...at(2, 0), unsure: true as const, startedAt };
  assert.deepEqual(advanceProgress(unsure, R, S, N(S[1], 200), 30_000).progress, unsure);
  assert.deepEqual(advanceProgress(unsure, R, S, S[2], 60_000), { progress: { ...at(3, 60_000), wayBack: { leftM: { least: 1112, most: 1112 } } }, reachedStopId: 3, serve: true,
    from: { ...at(2, 0), seen: startedAt }, wentBackTo: startedAt });
});
test("look-ahead reaches only the next two stops", () => {
  assert.equal(advanceProgress(at(1, 0), R, S, S[2], 60_000).reachedStopId, 3);   // B skipped, C is A+2
  assert.equal(advanceProgress(at(1, 0), R, S, S[3], 60_000).reachedStopId, null); // D is A+3
});
test("dwelling at a stop never reaches its twin", () => {
  assert.equal(advanceProgress(at(3, 0), R, S, N(S[2], 10), 60_000).reachedStopId, null); // C' is 32 m away and in look-ahead
  assert.equal(advanceProgress(at(4, 0), R, S, S[4], 60_000).reachedStopId, 5);            // after D, C' counts
});

// One road used both ways: A, B, C, the turning place D, and C2 and B2 across the road from C and B. Metres from C along the road.
const alongRoad = (x: number, y: number) => ({ lat: 18.33 + y / 111_195, lon: 121.37 + x / (111_195 * Math.cos((18.33 * Math.PI) / 180)) });
const twoWayRoad = (dM: number, c2M: number) => ([["A", -900, 8], ["B", -500, -8], ["C", 0, -8], ["D", dM, 8], ["C2", c2M, 8], ["B2", -500, 8]] as const)
  .map(([name, x, y], i) => ({ ...stop(i + 1, name, 0, 0, name === "A" || name === "D", 60), ...alongRoad(x, y) }));
/** A round from B and back: each stop as it is reached, "'" for one reached on the way back. */
function round(stops: ReturnType<typeof twoWayRoad>, o: { turnM: number; everyS?: number; noiseM?: number; kmh?: number; startM?: number;
  hidden?: (x: number) => boolean; pauseM?: number }): string {
  const { turnM, everyS = 5, noiseM = 5, kmh = 22, startM = 0, hidden = () => false, pauseM } = o;
  let seed = 7;
  const noise = () => { seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32; return (seed / 2 ** 31 - 1) * noiseM; };
  const metres: number[] = [];
  const stepM = (kmh / 3.6) * everyS;
  for (let m = startM - 400; m < 2 * turnM + 650; m += stepM) {
    metres.push(m);
    if (pauseM !== undefined && m <= pauseM && pauseM < m + stepM) for (let s = 0; s < 240; s += everyS) metres.push(pauseM);
  }
  let progress: EtrikeProgress = { ...at(2, 0) };
  const reached: string[] = [];
  metres.forEach((m, i) => {
    const x = m <= turnM ? m : 2 * turnM - m;
    if (hidden(x)) return;
    const q = advanceProgress(progress, R, stops, alongRoad(x + noise(), noise()), (i + 1) * everyS * 1000);
    progress = q.progress;
    if (q.reachedStopId !== null) reached.push(stops[q.reachedStopId - 1].name + (m > turnM ? "'" : ""));
  });
  return reached.join(" ");
}
const eachRoad = (fn: (dM: number, c2M: number, noiseM: number, label: string) => void, ds = [120, 150, 200, 400, 1500], c2s = [-30, 0, 10, 20, 30, 50, 80]) => {
  for (const dM of ds) for (const c2M of c2s) for (const noiseM of [5, 15]) fn(dM, c2M, noiseM, `D ${dM} m, C2 ${c2M} m after C, ${noiseM} m noise`);
};
/** Without the marks: on a short leg C2 can be reached between D and the turn, as the very next stop. */
const order = (reached: string) => reached.replaceAll("'", "");

test("on a road used both ways the stop across the road waits for the way back", () => {
  eachRoad((dM, c2M, noiseM, label) => {
    for (const kmh of [10, 22, 35]) assert.equal(order(round(twoWayRoad(dM, c2M), { turnM: dM, noiseM, kmh })), "C D C2 B2", `${label}, ${kmh} km/h`);
  });
  // With a position every 20 s a stop can stay unseen, but C2 is still never reached on the way out.
  eachRoad((dM, c2M, noiseM, label) => {
    for (const startM of [0, 15, 30, 45, 60]) {
      const reached = round(twoWayRoad(dM, c2M), { turnM: dM, noiseM, everyS: 20, startM });
      assert.doesNotMatch(reached, /^(C )?C2( |$)/, `${label}, from ${startM} m`);
    }
  });
});
test("a road that first leads away from a far turning place is not a way back", () => {
  const stops = twoWayRoad(400, 50).map((s, i) => (i === 3 ? { ...s, ...alongRoad(-380, 100) } : s));
  let progress: EtrikeProgress = at(3, 0);
  for (let x = 0; x <= 200; x += 5) {
    const q = advanceProgress(progress, R, stops, alongRoad(x, 0), 1_000 + x * 200);
    assert.equal(q.reachedStopId, null, `${x} m after C`);
    progress = q.progress;
  }
});
test("a pause on such a road changes nothing", () => {
  eachRoad((dM, c2M, noiseM, label) => {
    for (const pauseM of [0, dM, c2M, 2 * dM - c2M]) {
      assert.equal(order(round(twoWayRoad(dM, c2M), { turnM: dM, noiseM, pauseM })), "C D C2 B2", `${label}, pause at ${pauseM} m`);
    }
  });
});
test("an e-trike that turned round before the last stop, or was not seen there, still reaches the stops on the way back", () => {
  eachRoad((dM, c2M, noiseM, label) => {
    const stops = twoWayRoad(dM, c2M);
    assert.equal(round(stops, { turnM: dM - 80, noiseM }), "C C2' B2'", `${label}, turned round`);
    assert.equal(round(stops, { turnM: dM, noiseM, hidden: (x) => x > dM - 80 }), "C C2' B2'", `${label}, not seen`);
  }, [400, 1500]);
  // The last stop is so near that the e-trike is never far from C: then going back by 100 m tells, often only after C2.
  for (const [dM, c2M, reached] of [[120, -30, "C B2'"], [150, -30, "C C2' B2'"], [150, 0, "C B2'"], [200, 30, "C B2'"]] as const) {
    assert.equal(round(twoWayRoad(dM, c2M), { turnM: dM - 70 }), reached, `D ${dM} m, C2 ${c2M} m after C`);
  }
  // C2 itself unseen as well: B2 shows that it is on the way back.
  eachRoad((dM, c2M, noiseM, label) => {
    assert.equal(round(twoWayRoad(dM, c2M), { turnM: dM, noiseM, hidden: (x) => x > 40 || (x > -200 && x < -60) }).split(" ").at(-1), "B2'", label);
  });
});
test("progress stored before the update works, and only a road used both ways is noted", () => {
  const stops = twoWayRoad(400, 20);
  // Stored by the version before the notes, half-way to D: at D and C2 it goes on as always.
  let progress: EtrikeProgress = { ...at(3, 0), seen: { ...alongRoad(150, 0), atMs: 5_000 } };
  const reached = [200, 260, 320, 380, 400, 340, 280, 220, 160, 100, 40, -20].map((x, i) => {
    const q = advanceProgress(progress, R, stops, alongRoad(x, 0), 10_000 + i * 5_000);
    progress = q.progress;
    return q.reachedStopId;
  });
  assert.deepEqual(reached.filter((id) => id !== null), [4, 5]);
  // Nothing in it says that they turned: near C2 is not at C2.
  const old = advanceProgress(at(3, 0), R, stops, alongRoad(70, 0), 60_000);
  assert.equal(old.reachedStopId, null);
  assert.deepEqual(old.progress.wayBack, { leftM: { least: 330, most: 330 } });
  assert.deepEqual(advanceProgress(at(2, 0), R, S, N(S[1], 300), 60_000).progress, at(2, 0)); // two stops on is D, far away
});
// P and Q are 40 m apart: R15's zod refine refuses such a pair, so the admin site never produces it. The test pins
// advanceProgress for stops that reach the DB another way (SQL fixtures, data saved before R15).
test("dwelling still reaches the very next stop when it is close", () => {
  const P = stop(11, "P", 18.1, 121.0, true, 60), Q = { ...stop(12, "Q", 0, 0, false, 60), ...N(P, 40) },
    F = stop(13, "F", 18.11, 121.0, false, 120);
  const atP = advanceProgress(at(13, 0), R, [P, Q, F], N(P, 15), 20_000).progress;
  assert.equal(atP.lastStopId, 11);
  assert.equal(advanceProgress(atP, R, [P, Q, F], N(P, 45), 30_000).reachedStopId, 12); // 45 m from P, 5 m from Q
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

// The road of S: north along 121.0 from A to D and back the same way. One stretch is 1112 m.
const road = (points: [number, number][]) => builtLine(points.map(([lat, lon]) => ({ lat, lon })))!.polyline;
const ROAD = road([[18.0, 121.0], [18.03, 121.0], [18.0, 121.0]]);
const LINE = loopLine(ROAD, S)!;
const between = { lat: 18.015, lon: 121.0002 }; // 21 m east of the road, halfway between B and C
const nextIds = (point: { lat: number; lon: number }, line = LINE, stops = S) => spotsOnLoop(line, stops, point).map((s) => s.nextStopId);

test("the loop's road: every stop along it, and stop 1 once more at its end", () => {
  assert.deepEqual(LINE.stopMeasuresM.map((m) => Math.round(m)), [0, 1112, 2224, 3336, 4448, 5560, 6672]);
  assert.equal(loopLine(null, S), null);
  assert.equal(loopLine("", S), null);
  assert.equal(loopLine(ROAD, S.map((s) => ({ ...s, lon: 121.01 }))), null); // the stops moved 1 km away
  assert.equal(loopLine(ROAD, []), null);
});
test("a spot belongs to the stop that comes next, once for each way", () => {
  const [out, back] = spotsOnLoop(LINE, S, between);
  assert.deepEqual([out.nextStopId, back.nextStopId], [3, 6]);                // C on the way out, B' on the way back
  assert.deepEqual([out.lat.toFixed(5), out.lon.toFixed(5)], ["18.01500", "121.00000"]); // on the road, not where they tapped
  assert.deepEqual([Math.round(out.measureM), Math.round(back.measureM)], [1668, 5004]);
  assert.deepEqual(nextIds({ lat: 18.005, lon: 121 }), [2, 1]);               // back from B' it goes round to A
  assert.deepEqual(nextIds({ lat: 18.0299, lon: 121 }), [4]);                 // at the turn it is one place
  assert.deepEqual(nextIds({ lat: 18.015, lon: 121.0009 }), [3, 6]);          // 95 m
  assert.deepEqual(nextIds({ lat: 18.015, lon: 121.00096 }), []);             // 101 m
});
test("a round loop has one way; after the last stop comes stop 1, also where the line runs on past it", () => {
  const T = [stop(11, "Market", 18.3, 121.37, false, 60), stop(12, "School", 18.305, 121.37, false, 60), stop(13, "Plaza", 18.305, 121.376, true, 60)];
  const start: [number, number] = [18.3, 121.37], school: [number, number] = [18.305, 121.37], plaza: [number, number] = [18.305, 121.376];
  const line = loopLine(road([start, school, plaza, start]), T)!;
  assert.deepEqual(nextIds({ lat: 18.3025, lon: 121.37 }, line, T), [12]);
  assert.deepEqual(nextIds({ lat: 18.3025, lon: 121.373 }, line, T), [11]);
  // The line begins 220 m before the Market and ends there again.
  const early = loopLine(road([[18.298, 121.37], school, plaza, [18.3, 121.3701], [18.298, 121.37]]), T)!;
  assert.deepEqual(nextIds({ lat: 18.2985, lon: 121.37 }, early, T), [11, 12]);
});
test("the ways are told apart by where they go, else by the next stop", () => {
  assert.deepEqual(directionOptions(S, [3, 6]), [{ nextStopId: 3, directionLabel: "towards D" }, { nextStopId: 6, directionLabel: "towards A" }]);
  // Between B and C both ways when no end is marked: the last stop is on both.
  assert.deepEqual(directionOptions(S.map((s) => ({ ...s, isEnd: false })), [3, 6]).map((o) => o.directionLabel), ["towards C", "towards B'"]);
});
test("a spot is named after the stops around it", () => {
  assert.equal(spotLabel(S, 3), "Between B and C");
  assert.equal(spotLabel(S, 1), "Between B' and A");
  assert.equal(spotLabel(S, 99), "On the route"); // the stop was taken off the route
});
test("the push when a wait ends says what happened and what to do, never where", () => {
  const next = "Not on board? Open the app to wait for the next one.";
  assert.deepEqual(waitEndedText("served", false), { title: "An e-trike reached your stop", body: next });
  assert.deepEqual(waitEndedText("served", true), { title: "An e-trike reached your spot", body: next });
  for (const atSpot of [false, true]) {
    assert.deepEqual(waitEndedText("expired", atSpot), { title: "Your wait ended after 20 minutes", body: "Still waiting? Open the app to wait again." });
  }
});
test("ETA to a spot: the next stop's, without the part of the leg after the spot", () => {
  const spot = spotsOnLoop(LINE, S, between)[0];
  const eta = (last: number, sinceS: number, vehicle: { lat: number; lon: number }, more = {}) =>
    etaToSpot(LINE, S, { ...at(last, 0), ...more }, R, spot, vehicle, sinceS * 1000);
  assert.equal(eta(1, 0, S[0]), 180);                       // A to C is 240, half of B to C is 60
  assert.equal(eta(1, 30, N(S[0], 200)), 150);
  assert.equal(eta(2, 50, N(S[1], 300)), 60);               // never less than a minute
  assert.equal(eta(5, 0, S[4]), 420);                       // on the way back: over A
  assert.equal(eta(2, 60, N(S[1], 600)), 60);               // 44 m past the spot: it is there
  assert.equal(eta(2, 70, N(S[1], 700)), 830);              // past them: once more round
  assert.equal(eta(1, 0, S[0], { lastStopId: null }), null); // starting soon
  assert.equal(eta(1, 601, S[0]), null);
  assert.equal(etaToSpot(LINE, S, at(1, 0), R, { ...spot, nextStopId: 99 }, S[0], 0), null);
});
test("a driver went past a spot: before it, then after it, on the same leg", () => {
  const past = (nextStopId: number, fromM: number, toM: number | null) =>
    wentPast(LINE, S, nextStopId, between, N(S[0], fromM), toM === null ? null : N(S[0], toM));
  assert.ok(past(3, 1300, 1900));
  assert.ok(past(3, 1300, null));                            // at C, or past it
  assert.ok(!past(3, 1300, 1600) && !past(3, 1700, 1900) && !past(3, 1700, null));
  assert.ok(past(6, 1900, 1300) && !past(6, 1300, 1900));    // on the way back it is the other way round
  // Not certain: seen off the road, or before the leg began.
  assert.ok(!wentPast(LINE, S, 3, between, { lat: 18.012, lon: 121.002 }, null));
  assert.ok(!wentPast(LINE, S, 3, between, N(S[0], 1300), { lat: 18.018, lon: 121.002 }));
  assert.ok(!past(3, 900, null));
});
test("a wait is at a stop or at a spot, never both or neither", () => {
  const base = { routeId: 1, clientRequestId: "12345678" };
  const spot = { lat: 18, lon: 121 };
  const ok = (body: object) => CreateEtrikeWaitBody.safeParse(body).success;
  assert.deepEqual(CreateEtrikeWaitBody.parse({ ...base, stopId: 2 }), { ...base, stopId: 2 });
  assert.deepEqual(CreateEtrikeWaitBody.parse({ ...base, spot: { ...spot, nextStopId: 3 } }), { ...base, spot: { ...spot, nextStopId: 3 } });
  assert.ok(ok({ ...base, spot }));
  for (const bad of [{}, { stopId: 2, spot }, { spot: { lat: 91, lon: 121 } }, { spot: { lat: 18 } }, { spot: { lat: "18", lon: 121 } }, { spot: { ...spot, nextStopId: 0 } }, { stopId: "2" }]) {
    assert.ok(!ok({ ...base, ...bad }), JSON.stringify(bad));
  }
});
