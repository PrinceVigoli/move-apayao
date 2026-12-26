import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as v from "./etrike-route-view";

const stop = (id: number, sequence: number, waitingCount = 0) =>
  ({ id, name: `Stop ${id}`, sequence, directionLabel: "towards Stop 3", waitingCount });
const LOOP = [stop(1, 1), stop(2, 2), stop(3, 3, 2), stop(4, 4)];

test("nextStopId: the one after the last stop, round the loop, ordered by sequence", () => {
  assert.equal(v.nextStopId(LOOP, 1), 2);
  assert.equal(v.nextStopId(LOOP, 3), 4);
  assert.equal(v.nextStopId(LOOP, 4), 1);
  assert.equal(v.nextStopId([LOOP[3], LOOP[0], LOOP[2], LOOP[1]], 1), 2);
});

test("nextStopId: none before the first stop, for a retired stop, or on a route of one stop", () => {
  assert.equal(v.nextStopId(LOOP, null), null);
  assert.equal(v.nextStopId(LOOP, 99), null);
  assert.equal(v.nextStopId([stop(1, 1), stop(2, 2)], 1), 2);
  assert.equal(v.nextStopId([stop(1, 1)], 1), null, "never the last stop itself");
  assert.equal(v.nextStopId([], null), null);
});

test("etrikeStopRows: a count on every stop, one next stop, and the last one reached", () => {
  const rows = v.etrikeStopRows(LOOP, 1);
  assert.deepEqual(rows.map((r) => [r.id, r.ordinal, r.isLast, r.isNext, r.waiting]), [
    [1, 1, true, false, 0], [2, 2, false, true, 0], [3, 3, false, false, 2], [4, 4, false, false, 0],
  ]);
  assert.equal(rows[0].directionLabel, "towards Stop 3");
  // Rows come out in sequence order whatever order the server sends (ruling C4).
  assert.deepEqual(v.etrikeStopRows([LOOP[2], LOOP[0], LOOP[3], LOOP[1]], 1).map((r) => r.id), [1, 2, 3, 4]);
  assert.deepEqual(v.sortStops([LOOP[1], LOOP[0]]).map((s) => s.id), [1, 2]);
  assert.equal(v.waitingText(-1), "0 waiting");
  assert.equal(v.waitingText(3), "3 waiting");
});

test("a stop counts only the people at it: its total minus those on the road before it", () => {
  const stops = [{ ...stop(1, 1, 3), spotWaitingCount: 2 }, { ...stop(2, 2, 1), spotWaitingCount: 1 }, stop(3, 3, 4)];
  const rows = v.etrikeStopRows(stops, null);
  assert.deepEqual(rows.map((r) => [r.waiting, r.onRoad]), [[1, 2], [0, 1], [4, 0]], "the last one is from an old server");
  assert.equal(rows[0].a11y, "Stop 1, Stop 1, towards Stop 3, 1 waiting, 2 more on the road before it");
  // A wrong answer never shows as a negative count.
  assert.equal(v.etrikeStopRows([{ ...stop(1, 1, 1), spotWaitingCount: 2 }], null)[0].waiting, 0);
});

test("a row for a screen reader: number, name, direction, people, then next or last reached", () => {
  const rows = v.etrikeStopRows(LOOP, 1);
  assert.equal(rows[0].a11y, "Stop 1, Stop 1, towards Stop 3, 0 waiting, last reached");
  assert.equal(rows[1].a11y, "Stop 2, Stop 2, towards Stop 3, 0 waiting, next stop");
});

test("etrikeHomeState: a failed fetch is never 'not assigned'; a saved answer is kept", () => {
  const A = { route: {}, stops: [] };
  const none = { data: undefined, saved: false };
  assert.equal(v.etrikeHomeState({ ...none, view: "loading" }), "loading");
  assert.equal(v.etrikeHomeState({ ...none, view: "error" }), "error");
  assert.equal(v.etrikeHomeState({ data: { assignment: null }, view: "fresh", saved: false }), "unassigned");
  // The last poll failed (the server's error, or no signal): the route stays.
  assert.equal(v.etrikeHomeState({ data: { assignment: A }, view: "fresh", saved: false }), "assigned");
  assert.equal(v.etrikeHomeState({ data: { assignment: A }, view: "saved", saved: false }), "assigned");
});

test("etrikeHomeState: no signal is not loading, and not 'no route yet'", () => {
  const none = { data: undefined, saved: false };
  assert.equal(v.etrikeHomeState({ ...none, view: "no_signal" }), "no_signal");
  assert.equal(v.etrikeHomeState({ ...none, view: "no_signal", saved: true }), "assigned", "the saved route");
  assert.equal(v.etrikeHomeState({ ...none, view: "loading", saved: true }), "assigned");
  assert.equal(v.etrikeHomeState({ ...none, view: "no_signal", saved: undefined }), "loading", "still reading the phone");
  // "Not assigned" was true before the signal went: it may have changed.
  assert.equal(v.etrikeHomeState({ data: { assignment: null }, view: "saved", saved: false }), "no_signal");
  // The server refused: the saved route is not this driver's any more.
  assert.equal(v.etrikeHomeState({ ...none, view: "error", saved: true }), "error");
});

test("shownEtrikeRoute: without a live answer the counts and people are unknown, never old ones", () => {
  const route = { id: 7, name: "Route 1", fare: 15 };
  const spot = { id: 5, lat: 18.3, lon: 121.3, nextStopId: 2, label: "Between Stop 1 and Stop 2" };
  const assignment = { route, stops: LOOP, lastStopId: 3, full: true, spotWaits: [spot] };
  const now = v.shownEtrikeRoute({ assignment, live: true, saved: null })!;
  assert.deepEqual([now.stops, now.spots, now.lastStopId, now.full], [LOOP, [spot], 3, true]);
  const old = v.shownEtrikeRoute({ assignment, live: false, saved: null })!;
  assert.deepEqual(old.stops.map((s) => s.waitingCount), [null, null, null, null]);
  assert.deepEqual([old.lastStopId, old.full, old.spots], [3, true, []]);
  const { waitingCount: _count, ...saved1 } = LOOP[0];
  const saved = v.shownEtrikeRoute({ assignment: null, live: false, saved: { route, stops: [saved1] } })!;
  assert.deepEqual(saved, { route, stops: [{ ...saved1, waitingCount: null }], lastStopId: null, full: null, spots: [] });
  assert.equal(v.shownEtrikeRoute({ assignment: null, live: false, saved: null }), null);
  assert.equal(v.shownEtrikeRoute({ assignment: null, live: false, saved: undefined }), null);
});

test("shownEtrikeRoute: an old server has nobody on the road", () => {
  const assignment = { route: { id: 7, name: "Route 1", fare: 15 }, stops: LOOP, lastStopId: null, full: false };
  assert.deepEqual(v.shownEtrikeRoute({ assignment, live: true, saved: null })!.spots, []);
});

test("an unknown count is a dash, said in words to a screen reader", () => {
  assert.equal(v.waitingText(null), "– waiting");
  const [row] = v.etrikeStopRows([{ ...LOOP[2], waitingCount: null, spotWaitingCount: 1 }], null);
  assert.deepEqual([row.waiting, row.onRoad], [null, 0]);
  assert.equal(row.a11y, "Stop 1, Stop 3, towards Stop 3, how many are waiting is not known");
});

// The next stop is stop 2; metres ahead come from the map's own road maths.
const wayOf = (m: number | null, over: object = {}) =>
  m === null ? null : { m, passed: false, byRoad: true, inFront: true, ...over };
const spotAt = (id: number, m: number | null, nextStopId = 2, over: object = {}) =>
  ({ id, lat: id, lon: 0, nextStopId, way: wayOf(m, over) });
const ahead = (spots: ReturnType<typeof spotAt>[], stop: number | null | ReturnType<typeof wayOf>, over: object = {}) =>
  v.nextUp({
    stops: LOOP,
    lastStopId: 1,
    live: true,
    spots,
    wayTo: (place) => ("way" in place ? (place as ReturnType<typeof spotAt>).way : typeof stop === "object" ? stop : wayOf(stop)),
    ...over,
  });

test("nextUp: the next stop, with how far it is and the people at it", () => {
  assert.deepEqual(ahead([], 900), { kind: "stop", ordinal: 2, name: "Stop 2", waiting: 0, m: 900 });
  assert.deepEqual(ahead([], null, { lastStopId: 2 }), { kind: "stop", ordinal: 3, name: "Stop 3", waiting: 2, m: null });
  // Without signal the phone still knows the road and where it is.
  assert.deepEqual(ahead([], 900, { stops: LOOP.map((s) => ({ ...s, waitingCount: null })), live: false }), {
    kind: "stop", ordinal: 2, name: "Stop 2", waiting: null, m: 900,
  });
});

test("nextUp: no metres to a stop that was passed, or when only the straight distance is known", () => {
  const metres = (over: object) => {
    const next = ahead([], wayOf(300, over));
    return next?.kind === "stop" ? next.m : "no stop";
  };
  assert.equal(metres({}), 300);
  assert.equal(metres({ passed: true }), null);
  assert.equal(metres({ byRoad: false }), null);
});

test("nextUp: someone waiting on the road before that stop comes first, the nearest of them", () => {
  assert.deepEqual(ahead([spotAt(1, 600), spotAt(2, 200)], 900), { kind: "point", count: 1, m: 200, before: "Stop 2" });
  // Two people at the same place are one line.
  assert.deepEqual(ahead([spotAt(1, 200), spotAt(2, 215), spotAt(3, 600)], 900), {
    kind: "point", count: 2, m: 200, before: "Stop 2",
  });
  // For a later stop: not yet.
  assert.equal(ahead([spotAt(1, 1500, 3)], 900)?.kind, "stop");
});

test("nextUp: a person the e-trike already passed is not 'ahead' again after the whole loop", () => {
  assert.equal(ahead([spotAt(1, 8000)], 900)?.kind, "stop");
  assert.deepEqual(ahead([spotAt(1, 8000), spotAt(2, 300)], 900), { kind: "point", count: 1, m: 300, before: "Stop 2" });
  // Behind it by the road, and nearer than the stop.
  assert.equal(ahead([spotAt(1, 60, 2, { passed: true })], 900)?.kind, "stop");
});

test("nextUp: without a position the person still shows, without metres", () => {
  assert.deepEqual(ahead([spotAt(1, null), spotAt(2, null)], null), { kind: "point", count: 2, m: null, before: "Stop 2" });
});

test("nextUp: before the first stop, and nothing when nobody knows which stop was last", () => {
  assert.deepEqual(ahead([spotAt(1, 100)], 100, { lastStopId: null }), { kind: "start" });
  assert.equal(ahead([], null, { lastStopId: null, live: false }), null, "after a start without signal");
});

/** For the voice: the next stop is stop 2, `stop` metres ahead, with `waiting` people at it. */
const waits = (spots: ReturnType<typeof spotAt>[], stop: ReturnType<typeof wayOf>, waiting = 2, over: object = {}) =>
  v.waitingAhead({
    stops: LOOP.map((s) => ({ ...s, lat: 18.3, lon: s.id, waitingCount: s.id === 2 ? waiting : 9 })),
    lastStopId: 1,
    spots,
    wayTo: (place) => ("way" in place ? (place as ReturnType<typeof spotAt>).way : stop),
    ...over,
  });

test("waitingAhead: the next stop when people wait there, else nobody", () => {
  assert.deepEqual(waits([], wayOf(280)), { stopId: 2, at: { lat: 18.3, lon: 2 }, count: 2, m: 280 });
  assert.equal(waits([], wayOf(280), 0), null, "the 9 people at stop 3 are not next");
  assert.equal(waits([], wayOf(280), 2, { lastStopId: null }), null, "no stop reached yet");
});

test("waitingAhead: people on the road before that stop come first, those at one place together", () => {
  const people = [spotAt(1, 600), spotAt(2, 200), spotAt(3, 215)];
  assert.deepEqual(waits(people, wayOf(900)), { stopId: 2, at: { lat: 2, lon: 0 }, count: 2, m: 200 });
  // Behind the e-trike: the stop is next, with those who wait at the stop itself.
  const stops = LOOP.map((s) => ({ ...s, lat: 18.3, lon: s.id, waitingCount: 3, spotWaitingCount: 1 }));
  assert.equal(waits([spotAt(1, 60, 2, { passed: true, inFront: false })], wayOf(280), 0, { stops })?.count, 2);
});

test("waitingAhead: only where the road says that the place is still in front", () => {
  for (const over of [{ passed: true, inFront: false }, { inFront: false }, { byRoad: false }]) {
    assert.equal(waits([], wayOf(200, over)), null, JSON.stringify(over));
    assert.equal(waits([spotAt(1, 100, 2, over)], null), null, JSON.stringify(over));
  }
  assert.equal(waits([], null), null, "no position");
  // Beside someone on the road: the stop is not said yet.
  assert.equal(waits([spotAt(1, 10, 2, { inFront: false })], wayOf(280)), null);
});

test("the strip above the buttons says it in a few words", () => {
  const market = { kind: "stop", ordinal: 3, name: "Market", waiting: 2, m: 800 } as const;
  assert.deepEqual(v.nextUpStrip(market), { label: "Next stop", value: "3 · Market · 800 m · 2 waiting" });
  assert.equal(v.nextUpStrip({ ...market, m: 12 }).value, "3 · Market · here · 2 waiting");
  assert.equal(v.nextUpStrip({ ...market, m: null }).value, "3 · Market · 2 waiting");
  assert.equal(v.nextUpStrip({ ...market, waiting: null }).value, "3 · Market · 800 m · – waiting");
  assert.deepEqual(v.nextUpStrip({ kind: "point", count: 1, m: 200, before: "Pudtol Market" }), {
    label: "Next", value: "1 waiting · 200 m ahead",
  });
  assert.equal(v.nextUpStrip({ kind: "point", count: 2, m: 12, before: "x" }).value, "2 waiting · here");
  assert.equal(v.nextUpStrip({ kind: "point", count: 1, m: null, before: "Pudtol Market" }).value, "1 waiting · before Pudtol Market");
  assert.deepEqual(v.nextUpStrip({ kind: "start" }), { label: "Next stop", value: "Drive to a stop on your route to start." });
});

test("the pill: duty and route; no signal comes first, in amber", () => {
  assert.deepEqual(v.etrikePill({ onDuty: true, noSignal: false, route: "Route 1" }), {
    dot: "on", tone: "normal", text: "On duty · Route 1", a11y: "On duty, Route 1. Opens the details.",
  });
  assert.equal(v.etrikePill({ onDuty: false, noSignal: false, route: "Route 1" }).text, "Off duty · Route 1");
  assert.deepEqual(v.etrikePill({ onDuty: true, noSignal: true, route: "Route 1" }), {
    dot: "on", tone: "warning", text: "No signal · Route 1", a11y: "No signal. On duty, Route 1. Opens the details.",
  });
});

test("one notice at a time over the map, what the driver just did first", () => {
  const none = { error: false, fullError: false, locationOff: false, refreshFailed: false, needsAlwaysLocation: false, isOnline: true, positionKnown: true };
  assert.equal(v.etrikeHomeNotice(none), null);
  const all = { ...none, error: true, fullError: true, locationOff: true, refreshFailed: true, needsAlwaysLocation: true };
  assert.equal(v.etrikeHomeNotice(all), "error");
  assert.equal(v.etrikeHomeNotice({ ...all, error: false }), "full_error");
  assert.equal(v.etrikeHomeNotice({ ...all, error: false, fullError: false }), "location_off");
  assert.equal(v.etrikeHomeNotice({ ...none, refreshFailed: true, needsAlwaysLocation: true }), "refresh_failed");
  assert.equal(v.etrikeHomeNotice({ ...none, needsAlwaysLocation: true }), "always_location");
  assert.equal(v.etrikeHomeNotice({ ...none, isOnline: false, positionKnown: false }), "no_position");
  assert.equal(v.etrikeHomeNotice({ ...none, positionKnown: false }), null, "on duty the position is on its way");
});

test("etrikeOnlineControl: go online only when assigned; go offline is always reachable", () => {
  for (const state of ["loading", "error", "no_signal", "unassigned", "assigned"] as const) {
    assert.equal(v.etrikeOnlineControl({ state, isOnline: true }), "go_offline", state);
  }
  assert.equal(v.etrikeOnlineControl({ state: "assigned", isOnline: false }), "go_online");
  assert.equal(v.etrikeOnlineControl({ state: "unassigned", isOnline: false }), "none");
  assert.equal(v.etrikeOnlineControl({ state: "error", isOnline: false }), "none");
  assert.equal(v.etrikeOnlineControl({ state: "no_signal", isOnline: false }), "none");
});

test("displayedFull: the value being sent wins until the PUT settles", () => {
  assert.equal(v.displayedFull(false, true), true);
  assert.equal(v.displayedFull(true, false), false);
  assert.equal(v.displayedFull(true, null), true);
  assert.equal(v.displayedFull(false, null), false);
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

test("an old route on screen says why: no signal, or a server that could not answer", () => {
  assert.equal(v.etrikeStaleNotice({ view: "fresh", failed: false }), null);
  assert.equal(v.etrikeStaleNotice({ view: "loading", failed: false }), null);
  for (const view of ["saved", "no_signal"] as const) {
    assert.deepEqual(v.etrikeStaleNotice({ view, failed: false }), { icon: "wifi-off", text: "No signal. Showing saved information." });
  }
  // The server answered with an error: the signal is not the problem.
  const failed = v.etrikeStaleNotice({ view: "fresh", failed: true });
  assert.deepEqual(failed, { icon: "alert-circle", text: "Couldn't refresh. Showing saved information." });
});

test("wiring: one screen component per mode, no conditional hooks", () => {
  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /if \(APP_VARIANT === "trike"\) return <OnDemandDriveScreen \/>;/);
  assert.match(home, /view === "etrike" \? <EtrikeRoutePanel \/> : <EjeepRunsContent \/>/);
  assert.match(read("../app/(tabs)/_layout.tsx"), /title: homeTabTitle\(mode\)/);
});

test("wiring: the Route panel polls, starts duty via DriverStatusContext, and has no on-demand parts", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  assert.match(panel, /refetchInterval: ETRIKE_ROUTE_POLL_MS/);
  assert.match(panel, /useDriverStatus\(\)/);
  // Owner decision 2026-12-23: no pre-shift check, so no "Today's check" line.
  assert.doesNotMatch(panel, /SHIFT_CHECK|useShiftCheckStatus|showDoneLine|Today's check/);
  assert.match(panel, /setFullError\(ETRIKE_FULL_ERROR\)/);
  // A Full error from an earlier shift is cleared when duty starts or ends, so
  // it never shows again when nothing has failed.
  assert.match(panel, /useEffect\(\(\) => \{\s*setFullError\(null\);\s*\}, \[driver\.isOnline\]\);/);
  assert.match(panel, /const routeKey = \[\.\.\.getGetMyEtrikeRouteQueryKey\(\), LIVE_QUERY_TAG\] as const;/);
  assert.match(panel, /setQueryData\(routeKey/);
  assert.match(panel, /cancelQueries\(\{ queryKey: routeKey \}\)/);
  assert.match(panel, /profileRefetchOnTransition\(lastSignalRef\.current, signal\)/);
  assert.match(panel, /invalidateQueries\(\{ queryKey: getGetProfileQueryKey\(\) \}\)/);
  assert.match(panel, /detailsTitle=\{`\$\{route\.name\} · \$\{formatPeso\(route\.fare\)\}`\}/, "contract §5: fares with 2 decimals");
  // No signal: the saved route with dashes, "No signal" with nothing saved, and no Start before the profile.
  assert.match(panel, /const live = view === "fresh" && !routeQuery\.isError;/);
  assert.match(panel, /title="No signal"\s*body="Your route will show when it's back\."/);
  assert.match(panel, /title=\{ETRIKE_LOAD_ERROR_TITLE\}\s*body="Please try again\."/, "the server refused, so not the signal");
  assert.match(panel, /etrikeStaleNotice\(\{ view, failed: routeQuery\.isError \}\)/);
  assert.match(panel, /disabled=\{control === "go_online" && start\.disabled\}/);
  assert.match(panel, /start\.note \?\? ETRIKE_OFF_DUTY_LINE/);
  assert.doesNotMatch(panel, /useListTrips|useListFixedLoopOperatorRuns|TrikeTerminalPanel|useGetEarnings|useGetMyWellness/);
});

test("wiring: the e-trike home is the map with small parts over it", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  const home = panel.slice(panel.indexOf("<DriverMapHome"), panel.indexOf("function StatePage"));
  assert.match(home, /<LguRouteMap\s+kind="etrike"/);
  assert.match(home, /padding=\{padding\}/);
  // The shell has the SOS button and the scrolling: neither a second time.
  assert.doesNotMatch(home, /<SosButton|<ScrollView/);
  // The other views have no shell: SOS and End duty are theirs.
  const page = panel.slice(panel.indexOf("function StatePage"));
  assert.match(page, /leading=\{<SosButton/);
  assert.match(page, /<WithLocationChip>/);
  assert.equal(panel.match(/secondaryAction=\{endDuty\}/g)?.length, 3, "error, no signal and loading");
  // The location chip would cover the buttons here: it is one of the notices.
  assert.match(home, /notice === "location_off" && <LocationSettingsChip/);
  // Common questions: open Details and tap "End duty".
  const details = panel.slice(panel.indexOf("const details = ("), panel.indexOf("<DriverMapHome"));
  assert.match(details, /title=\{WORDS\.end\}/);
  assert.match(details, /ETRIKE_FULL_HINT/);
  assert.match(details, /<AlwaysLocationNotice/);
  assert.match(details, /row\.isLast && <StatusPill label="Last reached"/);
});

test("'End duty?': what the driver loses, and everybody who waits, counted once", () => {
  // Those on the road are in the number of the stop after them.
  const stops = [{ ...stop(1, 1, 2), spotWaitingCount: 2 }, stop(2, 2, 0), { ...stop(3, 3, 1), spotWaitingCount: 0 }];
  assert.equal(v.waitingOnRoute(stops), 3);
  assert.equal(v.waitingOnRoute(stops.map((s) => ({ ...s, waitingCount: null }))), null, "without signal nobody knows");
  assert.equal(v.endDutyBody(3), "Passengers will not see your e-trike any more. 3 people are waiting on your route.");
  assert.equal(v.endDutyBody(1), "Passengers will not see your e-trike any more. 1 person is waiting on your route.");
  for (const nobody of [0, null, v.waitingOnRoute([])]) {
    assert.equal(v.endDutyBody(nobody), "Passengers will not see your e-trike any more.");
  }
});

test("wiring: every 'End duty' of the e-trike asks first, on every page", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  const question = panel.slice(panel.indexOf("<QuestionSheet"), panel.indexOf("/>", panel.indexOf("<QuestionSheet")));
  assert.match(question, /visible=\{asking\}/);
  assert.match(question, /title="End duty\?"\s*body=\{endDutyBody\(waitingOnRoute\(stops\)\)\}\s*keepTitle="Keep driving"\s*endTitle=\{WORDS\.end\}/);
  assert.match(question, /onEnd=\{press\(\(\) => \{\s*setAsking\(false\);\s*void driver\.goOffline\(\);\s*\}\)\}/);
  // Nothing else in the panel ends the duty.
  assert.equal(panel.match(/goOffline\(/g)?.length, 1);
  assert.match(panel, /\{ title: WORDS\.end, onPress: askEnd, loading: busy \}/, "the pages without a map");
  assert.match(panel, /onPress=\{control === "go_offline" \? askEnd : press\(\(\) => void driver\.goOnline\(\)\)\}/, "the big switch");
  assert.match(panel.slice(panel.indexOf("const details = ("), panel.indexOf("<DriverMapHome")), /title=\{WORDS\.end\}[\s\S]{0,80}onPress=\{askEnd\}/);
  assert.match(panel, /<NotAssignedView\s+mode="etrike"\s+onEndDuty=\{askEnd\}/);
  assert.match(read("../components/NotAssignedView.tsx"), /onPress=\{onEndDuty \?\? \(\(\) => void driver\.goOffline\(\)\)\}/);
  // The sheet is on every page the driver can be on.
  const body = panel.slice(panel.indexOf("const question = ("), panel.indexOf("function StatePage"));
  const pages = body.match(/^ {2,4}return \(\s*<>/gm)?.length;
  assert.equal(pages, body.match(/^ {2,4}return \(/gm)?.length);
  assert.equal(pages, body.match(/\{question\}\s*<\/>/g)?.length);
  // Duty that ended by itself takes the question away; the end of a double tap answers nothing.
  assert.match(panel, /if \(control !== "go_offline"\) setAsking\(false\);\s*\}, \[control\]\);/);
  assert.match(panel, /useTouchGuard\(`\$\{asking\}\|\$\{control\}`\)/);
  assert.doesNotMatch(read("../components/FixedLoopOperatorPanel.tsx"), /QuestionSheet/, "the e-jeep does not ask");

  // The pages before the vehicle is known, when this phone has the driver's e-trike route.
  const home = read("../app/(tabs)/index.tsx").replace(/\r\n/g, "\n");
  const before = home.slice(home.indexOf("function useEtrikeEndDuty"), home.indexOf("function EjeepRunsContent"));
  assert.match(
    before,
    /<QuestionSheet\s*visible=\{asking && asks && !!endDuty\}\s*title="End duty\?"\s*body=\{endDutyBody\(null\)\}\s*keepTitle="Keep driving"\s*endTitle=\{WORDS\.end\}/,
  );
  assert.match(before, /onEnd=\{press\(\(\) => \{\s*setAsking\(false\);\s*endDuty\?\.onPress\(\);\s*\}\)\}/);
  assert.doesNotMatch(before, /goOffline/);
  // It closes when the duty ended by itself or another page comes.
  assert.match(before, /useEffect\(\(\) => setAsking\(false\), \[onDuty, page\]\);/);
  assert.match(before, /useTouchGuard\(`\$\{asking\}\|\$\{onDuty\}\|\$\{page\}`\)/);
  const lgu = before.slice(before.indexOf("function LguDriveContent"));
  assert.equal(lgu.match(/<WithLocationChip>/g)?.length, 3, "error, no signal and loading");
  assert.equal(lgu.match(/\{question\}\s*<\/WithLocationChip>/g)?.length, 3);
});

test("wiring: Full is a switch of its own beside the duty button, only on duty and when known", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  assert.match(panel, /secondary=\{\s*driver\.isOnline && shown\.full !== null \? \(/);
  assert.match(panel, /accessibilityRole="switch"\s*accessibilityLabel=\{ETRIKE_FULL_LABEL\}/);
  assert.match(panel, /disabled=\{pendingFull !== null\}/);
  assert.match(panel, /fullButton: \{\s*width: 96,\s*minHeight: 72,/);
});
