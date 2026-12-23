import assert from "node:assert/strict";
import { test } from "node:test";
import type { EtrikeVehicle } from "@workspace/api-client-react";
import { etrikeEtaLine, etrikeFareLine, etrikeRouteSubtitle, pickDefaultStop } from "./etrike-route";

const v = (o: Partial<EtrikeVehicle>): EtrikeVehicle => ({ id: 1, plateNumber: null, lat: 18, lon: 121, lastStopId: 1, full: false, etas: [], ...o });
test("etrikeFareLine", () => assert.equal(etrikeFareLine(15),
  "₱15.00, pay on board. Student, senior and PWD discounts apply on board."));
test("etrikeEtaLine: soonest non-full e-trike", () => {
  assert.equal(etrikeEtaLine([], 5), "No e-trike on this route right now");
  assert.equal(etrikeEtaLine([v({ etas: [{ stopId: 5, etaSeconds: 430 }] }), v({ id: 2, etas: [{ stopId: 5, etaSeconds: 200 }] })], 5), "Next e-trike in about 3 min");
  assert.equal(etrikeEtaLine([v({ etas: [{ stopId: 5, etaSeconds: 20 }] })], 5), "Next e-trike in about 1 min");
});
test("etrikeEtaLine: ignores full e-trikes", () =>
  assert.equal(etrikeEtaLine([v({ full: true, etas: [{ stopId: 5, etaSeconds: 60 }] }), v({ id: 2, etas: [{ stopId: 5, etaSeconds: 600 }] })], 5), "Next e-trike in about 10 min"));
test("etrikeEtaLine: all full", () =>
  assert.equal(etrikeEtaLine([v({ full: true, etas: [{ stopId: 5, etaSeconds: 60 }] })], 5), "E-trikes on this route are full right now"));
test("etrikeEtaLine: starting soon", () =>
  assert.equal(etrikeEtaLine([v({ etas: [] })], 5), "An e-trike is starting soon"));
test("etrikeRouteSubtitle", () => {
  assert.equal(etrikeRouteSubtitle({ fare: 15, liveVehicleCount: 0 }), "₱15.00 · No e-trike right now");
  assert.equal(etrikeRouteSubtitle({ fare: 15, liveVehicleCount: 1 }), "₱15.00 · 1 e-trike on the route");
  assert.equal(etrikeRouteSubtitle({ fare: 15, liveVehicleCount: 2 }), "₱15.00 · 2 e-trikes on the route");
});
const s = (id: number, lat: number, sequence = id, directionLabel = "towards X") => ({ id, name: `S${id}`, sequence, lat, lon: 121, isEnd: false, directionLabel, waitingCount: 0 });
test("pickDefaultStop: fallback or missing location picks nothing", () => {
  assert.deepEqual(pickDefaultStop([s(1, 18)], null), { kind: "none" });
  assert.deepEqual(pickDefaultStop([s(1, 18)], { lat: 18, lon: 121, isFallback: true }), { kind: "none" });
  assert.deepEqual(pickDefaultStop([], { lat: 18, lon: 121, isFallback: false }), { kind: "none" });
});
test("pickDefaultStop: nearest stop", () =>
  assert.deepEqual(pickDefaultStop([s(1, 18.01), s(2, 18.0)], { lat: 18, lon: 121, isFallback: false }), { kind: "stop", stopId: 2 }));
test("pickDefaultStop: twin within 100 m asks; 101 m does not", () => {
  const here = { lat: 18, lon: 121, isFallback: false };
  assert.deepEqual(pickDefaultStop([s(9, 18.00089, 9, "towards Y"), s(2, 18.0, 2)], here), { kind: "ask", stopIds: [2, 9] }); // ~99 m apart, sorted by sequence
  assert.deepEqual(pickDefaultStop([s(9, 18.00091, 9, "towards Y"), s(2, 18.0, 2)], here), { kind: "stop", stopId: 2 }); // ~101 m
});
test("pickDefaultStop: same-direction neighbour does not ask", () =>
  assert.deepEqual(pickDefaultStop([s(3, 18.00045, 3), s(2, 18.0, 2)], { lat: 18, lon: 121, isFallback: false }), { kind: "stop", stopId: 2 })); // ~50 m, both "towards X"

// Final review fix: a live wait on this route wins over location. The
// passenger reopening the route screen sees the ETA for the stop they are
// actually waiting at, with no twin prompt and with location denied.
test("pickDefaultStop: a live wait on this route selects its stop", () => {
  const here = { lat: 18, lon: 121, isFallback: false };
  const live = (o: Partial<{ routeId: number; stopId: number; status: "waiting" | "served" | "expired" | "cancelled" }>) =>
    ({ routeId: 1, wait: { routeId: 1, stopId: 1, status: "waiting" as const, ...o } });
  // Nearest is stop 2, but the passenger waits at stop 1.
  assert.deepEqual(pickDefaultStop([s(1, 18.01), s(2, 18.0)], here, live({})), { kind: "stop", stopId: 1 });
  // A twin pair beside the passenger does not ask again.
  assert.deepEqual(pickDefaultStop([s(9, 18.00089, 9, "towards Y"), s(2, 18.0, 2)], here, live({ stopId: 9 })), { kind: "stop", stopId: 9 });
  // Location denied or still on the fallback point.
  assert.deepEqual(pickDefaultStop([s(1, 18.01), s(2, 18.0)], null, live({})), { kind: "stop", stopId: 1 });
  assert.deepEqual(pickDefaultStop([s(1, 18.01), s(2, 18.0)], { ...here, isFallback: true }, live({})), { kind: "stop", stopId: 1 });
});
test("pickDefaultStop: an ended wait, another route's wait or an unknown stop falls back to location", () => {
  const here = { lat: 18, lon: 121, isFallback: false };
  const stops = [s(1, 18.01), s(2, 18.0)];
  for (const status of ["served", "expired", "cancelled"] as const)
    assert.deepEqual(pickDefaultStop(stops, here, { routeId: 1, wait: { routeId: 1, stopId: 1, status } }), { kind: "stop", stopId: 2 });
  assert.deepEqual(pickDefaultStop(stops, here, { routeId: 1, wait: { routeId: 2, stopId: 1, status: "waiting" } }), { kind: "stop", stopId: 2 });
  assert.deepEqual(pickDefaultStop(stops, here, { routeId: 1, wait: { routeId: 1, stopId: 7, status: "waiting" } }), { kind: "stop", stopId: 2 });
  assert.deepEqual(pickDefaultStop(stops, here, { routeId: 1, wait: null }), { kind: "stop", stopId: 2 });
  assert.deepEqual(pickDefaultStop(stops, null, { routeId: 1, wait: null }), { kind: "none" });
});
