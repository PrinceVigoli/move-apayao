import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { EtrikeRouteDetail, EtrikeVehicle, MapRoutesResponse } from "@workspace/api-client-react";
import {
  etrikeArrivalText,
  etrikeEtaLine,
  etrikeFareLine,
  etrikeRouteRows,
  etrikeRouteSubtitle,
  etrikeScreenRoute,
  etrikeStart,
  etrikeStopRow,
  farFromRouteText,
  pickDefaultStop,
  type ScreenRouteInput,
} from "./etrike-route";
import { etrikeVehiclePins } from "./map-pins";
import { STOP_SIZE } from "./map-tokens";
import { OLD_SERVER_ROUTES } from "./old-server";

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
test("etrikeEtaLine: on the route, but no time is known: as many as the map draws", () => {
  const line = (...vehicles: EtrikeVehicle[]) => {
    const text = etrikeEtaLine(vehicles, 5);
    assert.ok(text.startsWith(`${etrikeVehiclePins(vehicles).length} e-trike`), text);
    return text;
  };
  assert.equal(line(v({})), "1 e-trike is on this route. No time yet.");
  assert.equal(line(v({}), v({ id: 2 })), "2 e-trikes are on this route. No time yet.");
  // A full one is on the map too; its time is not promised.
  assert.equal(line(v({}), v({ id: 2, full: true, etas: [{ stopId: 5, etaSeconds: 60 }] })), "2 e-trikes are on this route. No time yet.");
  assert.equal(etrikeEtaLine([v({})], 5, "School"), "1 e-trike is on this route. No time yet.");
});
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

// While they wait here, the screen shows that place and asks for no other. It
// stays the chosen one when the wait ends, however late the screen heard of the
// wait. The stop after a spot is another place: "I'm waiting here" would send
// the drivers there.
test("the e-trike screen: the place of a live wait stays chosen, and the location picks only without one", () => {
  const source = readFileSync(new URL("../app/etrike/[id].tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(source, /const waiting = waitsHere\(wait, routeId, route\?\.stops \?\? \[\], nowMs, waitFresh\);/);
  assert.match(
    source,
    /const keepPlaceOf = useCallback\(\(from: EtrikeWait\) => \{\s*defaultAppliedRef\.current = true;\s*setAskStopIds\(null\);\s*setChosen\(\(now\) => \(now\?\.byHand \? now : \{ place: placeOfWait\(from\), byHand: false \}\)\);\s*\}, \[\]\);/,
  );
  assert.match(source, /if \(!liveStops \|\| waitPending \|\| waiting \|\| defaultAppliedRef\.current\) return;\s*const pick = pickDefaultStop\(liveStops, /);
  // Only an answer the server just gave chooses the place. Without signal the
  // last one can be of a wait that is over, and its place would stay.
  assert.match(source, /if \(wait && waiting && waitFresh\) keepPlaceOf\(wait\);\s*\}, \[wait, waiting, waitFresh, keepPlaceOf\]\);/);
  // "Cancel" can come before that answer. A wait on another route, or one that
  // was over already, gives no place.
  assert.match(
    source,
    /if \(mounted\.current && ended\.routeId === routeId && ended\.status === "cancelled"\) keepPlaceOf\(ended\);\s*await setCurrentWait\(ended\);/,
  );
  // "Keep it where it is": the wait's place, not no place at all.
  assert.match(source, /onKeep=\{\(\) => setChosen\(waitPlace && \{ place: waitPlace, byHand: false \}\)\}/);
});

test("the e-trike screen: a live wait that is gone without a word is said to have ended", () => {
  const source = readFileSync(new URL("../app/etrike/[id].tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(
    source,
    /useEffect\(\(\) => \{\s*setEndUnknown\(\(was\) => waitEndUnknown\(was, wait, nowMs, waitFresh\)\);\s*\}, \[wait, nowMs, waitFresh\]\);/,
  );
  // The server has to say that there is none: no answer yet is not that.
  assert.match(source, /const gone = endUnknown && waitQuery\.data\?\.wait === null;/);
  assert.match(source, /if \(gone\) AccessibilityInfo\.announceForAccessibility\(WAIT_COPY\.gone\);\s*\}, \[gone\]\);/);
  assert.match(source, /const view = etrikeWaitView\(wait, routeId, stopName, nowMs, \{[^}]*\bgone,\s*\}\);/);
  // Where "Your wait ended after 20 minutes" stands, above "I'm waiting here".
  const panel = readFileSync(new URL("../components/EtrikeWaitPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /const end = view\.text != null && <AppText variant="bodyStrong">\{view\.text\}<\/AppText>;/);
});

// P20: the route opens from the saved lines, and nothing old is shown as now.
const NOW = Date.parse("2026-12-24T08:43:30.000Z"); // 4:43 PM in Manila
/** A square loop with a stop on each corner. */
const SQUARE = "_funB_}}cV?o}@o}@??n}@n}@?";
const CORNERS = [[18.3, 121.4], [18.3, 121.41], [18.31, 121.41], [18.31, 121.4]] as const;
const NAMES = ["Plaza", "School", "Market", "Chapel"];
const corner = (i: number) => ({
  id: 11 + i,
  name: NAMES[i]!,
  sequence: i + 1,
  lat: CORNERS[i]![0],
  lon: CORNERS[i]![1],
  isEnd: i % 2 === 0,
  directionLabel: i < 2 ? "towards Market" : "towards Plaza",
});
const STOPS = [0, 1, 2, 3].map(corner);
const LINE = { polyline: SQUARE, lengthM: 4335, stopMeasuresM: [0, 1056, 2168, 3223], stopPinned: [true, true, true, true] };
const saved = (over: object = {}, version = "7"): MapRoutesResponse =>
  ({
    version,
    hopRadiusM: 100,
    attribution: "",
    ejeep: null,
    etrikeRoutes: [{ id: 5, name: "Luna loop", fare: 15, municipality: "Luna", stopsVersion: 2, stops: STOPS, line: LINE, ...over }],
  }) as MapRoutesResponse;
const live = (over: Partial<EtrikeRouteDetail> = {}): EtrikeRouteDetail => ({
  id: 5,
  name: "Luna loop",
  fare: 15,
  municipality: "Luna",
  stopCount: 4,
  liveVehicleCount: 1,
  description: null,
  polyline: SQUARE,
  stops: STOPS.map((stop) => ({ ...stop, waitingCount: 2 })),
  vehicles: [v({ lat: 18.3, lon: 121.4 })],
  myWait: null,
  ...over,
});
const screen = (over: Partial<ScreenRouteInput> = {}) =>
  etrikeScreenRoute({
    routeId: 5,
    live: live(),
    liveAt: NOW - 5_000,
    liveFailed: false,
    saved: saved(),
    savedAt: NOW - 3 * 3_600_000,
    offline: false,
    nowMs: NOW,
    ...over,
  });

test("etrikeScreenRoute: a new answer shows everything", () => {
  const route = screen()!;
  assert.equal(route.current, true);
  assert.equal(route.vehicles.length, 1);
  assert.deepEqual(route.stops.map((stop) => stop.waitingCount), [2, 2, 2, 2]);
  assert.equal(route.notice, null);
  assert.equal(route.roadNote, null);
  assert.deepEqual(route.line?.stops.map((stop) => stop.id), ["11", "12", "13", "14"]);
  assert.equal(route.line?.closed, true);
  assert.equal(route.dotted, false);
});

test("etrikeScreenRoute: without signal the route opens from the phone, and nothing old is shown", () => {
  const route = screen({ live: undefined, liveAt: 0, offline: true })!;
  assert.equal(route.name, "Luna loop");
  assert.equal(route.fare, 15);
  assert.equal(route.notice, "No signal. Last updated 1:43 PM.");
  assert.equal(route.current, false);
  assert.deepEqual(route.vehicles, []);
  assert.deepEqual(route.stops.map((stop) => stop.waitingCount), [null, null, null, null]);
  assert.ok(route.path.length > 3);
  // The signal went away while the screen was open.
  const cut = screen({ offline: true })!;
  assert.equal(cut.notice, "No signal. Last updated 4:43 PM.");
  assert.deepEqual([cut.vehicles.length, cut.stops[0]!.waitingCount], [0, null]);
  // Saved on another day.
  assert.equal(
    screen({ live: undefined, offline: true, savedAt: NOW - 2 * 86_400_000 })!.notice,
    "No signal. Last updated Tue, Dec 22, 4:43 PM.",
  );
});

test("etrikeScreenRoute: an answer older than 30 seconds says nothing about now", () => {
  const late = screen({ liveAt: NOW - 31_000 })!;
  assert.deepEqual([late.current, late.vehicles.length, late.notice], [false, 0, null]);
  const failed = screen({ liveFailed: true })!;
  assert.deepEqual([failed.current, failed.notice], [false, "Can't update right now. Last updated 4:43 PM."]);
});

test("etrikeScreenRoute: no road line is a dotted line and says so", () => {
  // The route's own line may be a straight guess; only the map's line is a road.
  const route = screen({ saved: saved({ line: null }) })!;
  assert.equal(route.line, null);
  assert.equal(route.dotted, true);
  assert.equal(route.path.length, 5, "back to the first stop");
  assert.equal(route.roadNote, "The road line is not ready. Stops are correct.");
  // Not known yet: says nothing.
  assert.equal(screen({ saved: undefined })!.roadNote, null);
});

test("etrikeScreenRoute: an old server draws its line, but nobody picks a spot on it", () => {
  const old = saved({ fare: 0, stops: STOPS.map((stop, i) => ({ ...stop, id: i + 1, directionLabel: "" })), line: { ...LINE, lengthM: 0, stopMeasuresM: [], stopPinned: [] } }, OLD_SERVER_ROUTES);
  const route = screen({ saved: old })!;
  assert.equal(route.line, null);
  assert.deepEqual([route.dotted, route.roadNote], [false, null]);
  assert.deepEqual(route.stops.map((stop) => stop.id), [11, 12, 13, 14]);
  // Only numbers from the phone: they are not the server's stop ids.
  const offline = screen({ saved: old, live: undefined, offline: true })!;
  assert.ok(offline.stops.every((stop) => stop.id < 0));
  assert.equal(offline.fare, null);
  const none = saved({ line: null }, OLD_SERVER_ROUTES);
  assert.equal(screen({ saved: none, live: live({ polyline: null }) })!.dotted, true);
});

test("etrikeScreenRoute: a line for other stops is not picked on", () => {
  const changed = live({ stops: [...STOPS.slice(1), { ...corner(0), id: 99 }].map((stop) => ({ ...stop, waitingCount: 0 })) });
  const route = screen({ live: changed })!;
  assert.equal(route.line, null);
  assert.equal(route.stopsChanged, true);
  assert.equal(route.stops.at(-1)!.id, 99);
  assert.equal(screen()!.stopsChanged, false);
});

test("etrikeScreenRoute: nothing known gives nothing", () => {
  assert.equal(screen({ live: undefined, saved: undefined }), null);
  assert.equal(screen({ live: undefined, saved: saved({ id: 6 }) }), null);
});

test("etrikeStart: opened with Pick me up here, with or without a tapped place", () => {
  assert.deepEqual(etrikeStart({ id: "5", pickup: "1" }), { spot: null });
  assert.deepEqual(etrikeStart({ id: "5", pickup: "1", lat: "18.3", lon: "121.4" }), { spot: { lat: 18.3, lon: 121.4 } });
  assert.deepEqual(etrikeStart({ id: "5", pickup: "1", lat: "18.3" }), { spot: null });
  assert.equal(etrikeStart({ id: "5", lat: "18.3", lon: "121.4" }), null);
});

test("etrikeArrivalText: to a stop, to a spot, and to me", () => {
  const near = [v({ etas: [{ stopId: 12, etaSeconds: 180 }], etaToMySpotSeconds: 170 }), v({ id: 2, full: true, etaToMySpotSeconds: 30 })];
  const names = (id: number) => (id === 12 ? "School" : undefined);
  const at = (place: Parameters<typeof etrikeArrivalText>[0]["place"], waitingThere = false, vehicles = near) =>
    etrikeArrivalText({ vehicles, place, waitingThere, stopName: names });
  const spot = { kind: "spot" as const, lat: 18.3, lon: 121.405, nextStopId: 12, label: "between Plaza and School" };
  assert.equal(at({ kind: "stop", stopId: 12 }), "Next e-trike in about 3 min");
  // A full e-trike never counts.
  assert.equal(at(spot, true), "3 min to you");
  // Before waiting there, only the time to the stop after it is known.
  assert.equal(at(spot), "Next e-trike at School in about 3 min");
  assert.equal(at(spot, true, [v({ etas: [{ stopId: 12, etaSeconds: 180 }] })]), "Next e-trike at School in about 3 min");
  assert.equal(at(spot, true, []), "No e-trike on this route right now");
  assert.equal(at(null), "Choose where you will wait.");
  // Nothing to wait for: say so before they choose.
  assert.equal(at(null, false, []), "No e-trike on this route right now");
});

test("etrikeRouteRows: without signal the routes are still there, without old numbers", () => {
  const { vehicles, stops, polyline, description, myWait, ...summary } = live();
  assert.deepEqual(etrikeRouteRows({ live: [summary], current: true, saved: undefined }), [
    { id: 5, name: "Luna loop", subtitle: "₱15.00 · 1 e-trike on the route" },
  ]);
  const quiet = [{ id: 5, name: "Luna loop", subtitle: "₱15.00" }];
  assert.deepEqual(etrikeRouteRows({ live: [summary], current: false, saved: undefined }), quiet);
  assert.deepEqual(etrikeRouteRows({ live: undefined, current: false, saved: saved() }), quiet);
  // An old server's map does not know the fare.
  assert.deepEqual(etrikeRouteRows({ live: undefined, current: false, saved: saved({ fare: 0 }, OLD_SERVER_ROUTES) }), [
    { id: 5, name: "Luna loop", subtitle: undefined },
  ]);
  assert.equal(etrikeRouteRows({ live: undefined, current: false, saved: undefined }), null);
  assert.deepEqual(etrikeRouteRows({ live: [], current: true, saved: saved() }), []);
});

test("farFromRouteText: asks only over 2 km, from a real position", () => {
  const route = screen()!;
  const from = (lat: number, more = {}) => farFromRouteText(route, { lat, lon: 121.405, isFallback: false, ...more });
  assert.equal(from(18.3), null);
  assert.equal(from(18.285), null);
  assert.equal(from(18.264), "You are 5.2 km from this route.");
  assert.equal(from(18.264, { isFallback: true }), null);
  assert.equal(farFromRouteText(route, null), null);
  // Without a road: from the nearest stop.
  assert.match(farFromRouteText({ ...route, line: null }, { lat: 18.264, lon: 121.405, isFallback: false })!, /^You are 5\.\d km from this route\.$/);
});

test("the list of routes: the saved ones without signal, and never a loading that does not end", () => {
  const source = readFileSync(new URL("../app/etrike/index.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(source, /etrikeRouteRows\(\{ live: query\.data\?\.routes, current: !offline && !query\.isError, saved: mapRoutes\.data \}\)/);
  assert.match(source, /\) : query\.isLoading \? \(\s*<LoadingState \/>\s*\) : \(\s*<ErrorState/);
  assert.match(source, /queryFn: \(\{ signal \}\) => limited\(/);
});

test("etrikeStopRow: the number is read first, and only a chosen stop is called selected", () => {
  const stop = { name: "Luna Plaza", directionLabel: "towards Market", waitingCount: 2 };
  assert.deepEqual(etrikeStopRow(stop, { number: 1, selected: false }), {
    subtitle: "towards Market · 2 waiting",
    accessibilityLabel: "Stop 1, Luna Plaza, towards Market, 2 waiting",
  });
  assert.equal(etrikeStopRow(stop, { number: 4, selected: true }).accessibilityLabel, "Stop 4, Luna Plaza, towards Market, 2 waiting, selected");
  // Without a new answer nobody knows how many wait.
  assert.deepEqual(etrikeStopRow({ ...stop, waitingCount: null }, { number: 2, selected: false }), {
    subtitle: "towards Market",
    accessibilityLabel: "Stop 2, Luna Plaza, towards Market",
  });
  assert.equal(etrikeStopRow({ ...stop, directionLabel: "", waitingCount: 0 }, { number: 3, selected: false }).subtitle, "0 waiting");
});

// Source checks: this screen needs React Native, which node cannot load.
test("the e-trike screen: each stop in the list has the number and the colours of its pin", () => {
  const source = readFileSync(new URL("../app/etrike/[id].tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  // One list of pins for both, so the numbers cannot differ.
  assert.match(source, /const stopPins = etrikeStopPins\(route\.stops, selectedId\);/);
  assert.match(source, /<AppMap\b[\s\S]*?\n\s*stops=\{stopPins\}/);
  assert.match(source, /const pin = stopPins\[index\]!;/);
  assert.match(source, /\{\.\.\.etrikeStopRow\(stop, pin\)\}/);
  assert.match(source, /leading=\{<StopNumber pin=\{pin\} \/>\}/);
  const badge = source.match(/function StopNumber\([\s\S]*?\n\}\n/)?.[0] ?? "";
  assert.match(badge, /const look = STOP_PINS\[pin\.line\];/);
  assert.match(badge, /borderColor: look\.ring, backgroundColor: pin\.selected \? look\.ring : look\.fill/);
  assert.match(badge, /color: pin\.selected \? look\.selectedNumber : look\.number/);
  assert.match(badge, /\{stopNumberText\(pin\)\}/);
});

test("the e-trike screen: a stop number of two digits stays on one line in its circle, however large the text", () => {
  const source = readFileSync(new URL("../app/etrike/[id].tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const number = (pattern: RegExp) => Number(source.match(pattern)?.[1]);
  const limit = number(/function StopNumber\([\s\S]*?maxFontSizeMultiplier=\{([\d.]+)\}/);
  assert.match(source, /\n  stopDisc: \{\s*width: STOP_SIZE,/);
  const inside = STOP_SIZE - 2 * number(/\n  stopDisc: \{[^}]*\bborderWidth: (\d+)/);
  // "44" is the widest number: 1.3525 times its letter size in Inter Bold. A phone rounds the size up to a whole pixel.
  for (const density of [1.5, 2, 2.625, 3]) {
    const size = Math.ceil(number(/\n  stopNumber: \{[^}]*\bfontSize: (\d+)/) * limit * density);
    assert.ok(1.3525 * size <= inside * density, `${1.3525 * size} of ${inside * density} px`);
  }
  assert.ok(number(/\n  stopNumber: \{[^}]*\blineHeight: (\d+)/) * limit <= inside);
  assert.ok(limit > 1, "with larger text the number is a little larger too");
});

test("the e-trike screen: full map in e-trike blue, a pinned bar, and a picker that is new each time", () => {
  const source = readFileSync(new URL("../app/etrike/[id].tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(source, /<AppMap\b[\s\S]*?style=\{StyleSheet\.absoluteFill\}/);
  assert.match(source, /kind: route\.dotted \? "walk" : "etrike"/);
  assert.match(source, /<RoutePointPicker\s+key=\{picking\.n\}/);
  assert.match(source, /service="etrike"/);
  // The bar is under the list, not in it.
  assert.match(source, /<\/ScrollView>\s*<View\b[^<]*\{bar\}/);
  assert.match(source, /bar=\{\s*<EtrikeWaitPanel/);
  assert.match(source, /paddingBottom: insets\.bottom/);
  // A dead connection cannot stop the questions about now.
  assert.equal(source.match(/queryFn: \(\{ signal \}\) => limited\(/g)?.length, 2);
  assert.match(source, /const liveFailed = routeQuery\.isError \|\| \(routeQuery\.failureCount > 0 && /);
  // The bar's buttons are never cut off, however large the text.
  assert.match(source, /barSheetMaxHeight\(windowHeight, topHeight, barHeight\)/);
  // Where they are, also when they allowed the location only in the picker.
  assert.match(source, /const onPoint = \(point: RoutePoint, from: LatLon \| null\)/);
  assert.match(readFileSync(new URL("../components/RoutePointPicker.tsx", import.meta.url), "utf8"), /onPoint\(view\.point, isFallback \? null : \{ lat, lon \}\)/);
  // One request at a time, and none can hang the button.
  assert.match(source, /if \(busyRef\.current\) return;/);
  assert.match(source, /answerWithin\(createEtrikeWait\(/);
  assert.match(source, /answerWithin\(cancelEtrikeWait\(/);
});
