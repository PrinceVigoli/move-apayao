import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as v from "./etrike-route-view";

const stop = (id: number, sequence: number, waitingCount = 0) =>
  ({ id, name: `Stop ${id}`, sequence, directionLabel: "towards Stop 3", waitingCount });
const LOOP = [stop(1, 1), stop(2, 2), stop(3, 3, 2), stop(4, 4)];

test("nextStopIds: the next two in loop order, wrapping, ordered by sequence", () => {
  assert.deepEqual(v.nextStopIds(LOOP, 1), [2, 3]);
  assert.deepEqual(v.nextStopIds(LOOP, 3), [4, 1]);
  assert.deepEqual(v.nextStopIds(LOOP, 4), [1, 2]);
  assert.deepEqual(v.nextStopIds([LOOP[3], LOOP[0], LOOP[2], LOOP[1]], 1), [2, 3]);
});

test("nextStopIds: nothing before the first stop, for a retired stop, or past the route's size", () => {
  assert.deepEqual(v.nextStopIds(LOOP, null), []);
  assert.deepEqual(v.nextStopIds(LOOP, 99), []);
  assert.deepEqual(v.nextStopIds([stop(1, 1), stop(2, 2)], 1), [2]); // never the last stop itself
  assert.deepEqual(v.nextStopIds([stop(1, 1)], 1), []);
  assert.deepEqual(v.nextStopIds([], null), []);
});

test("etrikeStopRows: waiting count on every stop, next and last marked", () => {
  const rows = v.etrikeStopRows(LOOP, 1);
  assert.deepEqual(rows.map((r) => [r.id, r.isLast, r.isNext, r.waitingText]), [
    [1, true, false, "0 waiting"], [2, false, true, "0 waiting"], [3, false, true, "2 waiting"], [4, false, false, "0 waiting"],
  ]);
  assert.equal(rows[0].directionLabel, "towards Stop 3");
  assert.equal(v.waitingText(-1), "0 waiting");
  assert.equal(v.waitingText(3), "3 waiting");
  // Rows come out in sequence order whatever order the server sends (ruling C4).
  assert.deepEqual(v.etrikeStopRows([LOOP[2], LOOP[0], LOOP[3], LOOP[1]], 1).map((r) => r.id), [1, 2, 3, 4]);
  assert.deepEqual(v.sortStops([LOOP[1], LOOP[0]]).map((s) => s.id), [1, 2]);
});

test("etrikeHomeState: a failed fetch is never 'not assigned'; a saved answer is kept", () => {
  const A = { route: {}, stops: [] };
  assert.equal(v.etrikeHomeState({ data: undefined, isError: false }), "loading");
  assert.equal(v.etrikeHomeState({ data: undefined, isError: true }), "error");
  assert.equal(v.etrikeHomeState({ data: { assignment: null }, isError: false }), "unassigned");
  assert.equal(v.etrikeHomeState({ data: { assignment: A }, isError: true }), "assigned");
});

test("etrikeOnlineControl: go online only when assigned; go offline is always reachable", () => {
  for (const state of ["loading", "error", "unassigned", "assigned"] as const) {
    assert.equal(v.etrikeOnlineControl({ state, isOnline: true }), "go_offline", state);
  }
  assert.equal(v.etrikeOnlineControl({ state: "assigned", isOnline: false }), "go_online");
  assert.equal(v.etrikeOnlineControl({ state: "unassigned", isOnline: false }), "none");
  assert.equal(v.etrikeOnlineControl({ state: "error", isOnline: false }), "none");
});

test("displayedFull: the value being sent wins until the PUT settles", () => {
  assert.equal(v.displayedFull(false, true), true);
  assert.equal(v.displayedFull(true, false), false);
  assert.equal(v.displayedFull(true, null), true);
  assert.equal(v.displayedFull(false, null), false);
});

test("etrikeStatusLine", () => {
  assert.equal(v.etrikeStatusLine({ isOnline: false, lastStopName: "Stop 1" }), v.ETRIKE_OFF_DUTY_LINE);
  assert.equal(v.etrikeStatusLine({ isOnline: true, lastStopName: null }), v.ETRIKE_START_HINT);
  assert.equal(v.ETRIKE_START_HINT, "Drive to a stop on your route to start.");
  assert.equal(v.etrikeStatusLine({ isOnline: true, lastStopName: "Stop 1" }), "Last stop reached: Stop 1");
});

test("shouldRefetchProfileAfter: 403/404 mean the class or assignment changed; network and 5xx do not", () => {
  assert.equal(v.shouldRefetchProfileAfter({ status: 403 }), true);
  assert.equal(v.shouldRefetchProfileAfter({ status: 404 }), true);
  assert.equal(v.shouldRefetchProfileAfter({ status: 500 }), false);
  assert.equal(v.shouldRefetchProfileAfter(new TypeError("Network request failed")), false);
  assert.equal(v.shouldRefetchProfileAfter(null), false);
});

test("routeFetchSignal: denied wins over saved data; network and 5xx say nothing", () => {
  const A = { route: {}, stops: [] };
  assert.equal(v.routeFetchSignal({ data: undefined, error: { status: 403 }, isError: true }), "denied");
  assert.equal(v.routeFetchSignal({ data: { assignment: A }, error: { status: 404 }, isError: true }), "denied");
  assert.equal(v.routeFetchSignal({ data: { assignment: null }, error: null, isError: false }), "unassigned");
  assert.equal(v.routeFetchSignal({ data: { assignment: A }, error: null, isError: false }), "assigned");
  assert.equal(v.routeFetchSignal({ data: { assignment: A }, error: new TypeError("Network request failed"), isError: true }), null);
  assert.equal(v.routeFetchSignal({ data: undefined, error: { status: 500 }, isError: true }), null);
  assert.equal(v.routeFetchSignal({ data: undefined, error: null, isError: false }), null);
});

test("profileRefetchOnTransition: once on moving into denied or unassigned, never per poll", () => {
  assert.equal(v.profileRefetchOnTransition(null, "denied"), true);
  assert.equal(v.profileRefetchOnTransition("assigned", "denied"), true);
  assert.equal(v.profileRefetchOnTransition("denied", "denied"), false);     // a lasting 403 (pending, suspended)
  assert.equal(v.profileRefetchOnTransition("assigned", "unassigned"), true); // class change answered 200 { assignment: null }
  assert.equal(v.profileRefetchOnTransition(null, "unassigned"), true);
  assert.equal(v.profileRefetchOnTransition("unassigned", "unassigned"), false);
  assert.equal(v.profileRefetchOnTransition("denied", "unassigned"), true);
  assert.equal(v.profileRefetchOnTransition("unassigned", "assigned"), false);
  assert.equal(v.profileRefetchOnTransition("assigned", null), false);
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("wiring: one screen component per mode, no conditional hooks", () => {
  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /if \(APP_VARIANT === "trike"\) return <OnDemandDriveScreen \/>;/);
  assert.match(home, /view === "etrike" \? <EtrikeRoutePanel \/> : <EjeepRunsContent \/>/);
  assert.match(read("../app/(tabs)/_layout.tsx"), /title: homeTabTitle\(mode\)/);
});

test("wiring: the Route panel polls, goes online via DriverStatusContext, and has no on-demand parts", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  assert.match(panel, /refetchInterval: ETRIKE_ROUTE_POLL_MS/);
  assert.match(panel, /useDriverStatus\(\)/);
  assert.match(panel, /<SosButton/);
  // Owner decision 2026-12-23: no pre-shift check, so no "Today's check" line.
  assert.doesNotMatch(panel, /SHIFT_CHECK|useShiftCheckStatus|showDoneLine|Today's check/);
  assert.match(panel, /setFullError\(ETRIKE_FULL_ERROR\)/);
  // A Full error from an earlier shift is cleared when the driver goes online or
  // offline, so it never shows again when nothing has failed.
  assert.match(panel, /useEffect\(\(\) => \{\s*setFullError\(null\);\s*\}, \[driver\.isOnline\]\);/);
  assert.match(panel, /const routeKey = \[\.\.\.getGetMyEtrikeRouteQueryKey\(\), LIVE_QUERY_TAG\] as const;/);
  assert.match(panel, /setQueryData\(routeKey/);
  assert.match(panel, /cancelQueries\(\{ queryKey: routeKey \}\)/);
  assert.match(panel, /profileRefetchOnTransition\(lastSignalRef\.current, signal\)/);
  assert.match(panel, /invalidateQueries\(\{ queryKey: getGetProfileQueryKey\(\) \}\)/);
  assert.match(panel, /Fare \$\{formatPeso\(/);                       // contract §5: fares with 2 decimals
  assert.doesNotMatch(panel, /useListTrips|useListFixedLoopOperatorRuns|TrikeTerminalPanel|useGetEarnings|useGetMyWellness/);
});
