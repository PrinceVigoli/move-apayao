/** The e-jeep driver's home: which trip, which one button, and what it says (release 2, D24a). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import type { FixedLoopReservation, FixedLoopRun, FixedLoopRunLoad } from "@workspace/api-client-react";
import {
  SAVING_LAST_TRIP,
  acceptsTouch,
  barKey,
  cancelTripQuestion,
  ejeepBar,
  ejeepHomeNotice,
  ejeepLguStops,
  ejeepPill,
  ejeepStrips,
  ejeepTripState,
  endTripQuestion,
  isDayOver,
  nextOnRoute,
  nextRunAfter,
  noTripText,
  pastNextStop,
  peopleBooked,
  pickRun,
  runsWithTaps,
  sendTripControl,
  seatText,
  sheetPassengers,
  shownTripId,
  timeHint,
  tooEarlyText,
  boardingRefusal,
  undoText,
  unmarkedBookings,
  type EjeepBarInput,
} from "./ejeep-home";
import { OFFLINE_ACTION_MESSAGE } from "./offline-errors";
import type { RunTap } from "./run-taps-core";
import { NO_ANSWER_MESSAGE } from "./within-time";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** A Manila time on the test day. */
const at = (time: string) => Date.parse(`2026-12-28T${time}:00+08:00`);
const STOPS = ["Pudtol Terminal", "Cabatacan", "Payanan", "ASC"].map((name, i) => ({
  key: `s${i}`,
  name,
  lat: 18.2 + i * 0.01,
  lon: 121.3,
}));

function run(id: number, time: string, over: Partial<FixedLoopRun> = {}): FixedLoopRun {
  return {
    id,
    serviceDate: "2026-12-28",
    direction: "to_asc",
    unitLabel: "E-Jeep 01",
    departureAt: new Date(at(time)).toISOString(),
    arrivalAt: new Date(at(time) + 30 * 60_000).toISOString(),
    stops: STOPS,
    status: "scheduled",
    currentStopIndex: 0,
    bookingOpen: true,
    ...over,
  };
}
const DAY = [run(1, "15:30", { status: "completed" }), run(2, "16:00"), run(3, "16:30", { direction: "to_pudtol" }), run(4, "17:00")];

const load = (onBoard: number, over: Partial<FixedLoopRunLoad> = {}): FixedLoopRunLoad => ({
  onBoard,
  seated: Math.min(19, onBoard),
  standing: Math.max(0, onBoard - 19),
  booked: 0,
  capacity: 29,
  placesFree: 29 - onBoard,
  full: onBoard === 29,
  carried: onBoard,
  ...over,
});

const booking = (id: number, name: string, over: Partial<FixedLoopReservation> = {}) =>
  ({
    id,
    passengerName: name,
    status: "confirmed",
    source: "app",
    seats: [id],
    standing: [],
    pickupIndex: 1,
    dropoffIndex: 3,
    pickupName: "Cabatacan",
    ...over,
  }) as FixedLoopReservation;
const spot = (lat: number) => ({ kind: "spot" as const, lat, lon: 121.3, label: "Between stops 1 and 2", segment: 0 });

const point = (lat: number) => ({ latitude: lat, longitude: 121.3 });
/** Straight north through all the stops, 1.1 km between two. */
const ROAD = [point(18.2), point(18.23)];

const arrive = (runId: number, fromIndex: number): RunTap => ({
  tapId: `a${fromIndex}`,
  runId,
  at: 0,
  kind: "arrive",
  fromIndex,
  toName: STOPS[fromIndex + 1].name,
});

// --- Which trip --------------------------------------------------------------------------------

test("pickRun: a trip under way, else the next one, kept for 20 minutes after its time", () => {
  assert.deepEqual(pickRun(DAY, at("15:40")), { id: 2, late: false });
  assert.deepEqual(pickRun(DAY, at("16:02")), { id: 2, late: true });
  assert.deepEqual(pickRun(DAY, at("16:21")), { id: 3, late: false });
  assert.equal(pickRun(DAY, at("17:21")), null);
  const running = DAY.map((r) => (r.id === 2 ? { ...r, status: "on_route" as const } : r));
  assert.deepEqual(pickRun(running, at("17:30")), { id: 2, late: false });
  assert.equal(pickRun([], at("16:00")), null);
});

test("pickRun: the earliest trip, whatever order the list has", () => {
  assert.deepEqual(pickRun([...DAY].reverse(), at("15:40")), { id: 2, late: false });
});

test("nextRunAfter: finished late, the trip whose time is long over is skipped", () => {
  assert.equal(nextRunAfter(DAY, DAY[1], at("16:28"))?.id, 3);
  assert.equal(nextRunAfter(DAY, DAY[1], at("16:55"))?.id, 4);
  assert.equal(nextRunAfter(DAY, DAY[3], at("17:28")), null);
});

test("runsWithTaps: an arrival that is still on the phone counts, so the next trip can be chosen without signal", () => {
  const running = DAY.map((r) => (r.id === 2 ? { ...r, status: "on_route" as const, currentStopIndex: 1 } : r));
  assert.deepEqual(runsWithTaps(running, []), running);
  const oneMore = runsWithTaps(running, [arrive(2, 1)]);
  assert.deepEqual([oneMore[1].status, oneMore[1].currentStopIndex], ["on_route", 2]);
  const over = runsWithTaps(running, [arrive(2, 1), arrive(2, 2)]);
  assert.equal(over[1].status, "completed");
  assert.deepEqual(pickRun(over, at("16:28")), { id: 3, late: false });
  // Another trip's taps change nothing.
  assert.equal(runsWithTaps(running, [arrive(9, 1)])[1].currentStopIndex, 1);
});

test("shownTripId: the trip under way stays on Home; another one shows only while Details is open", () => {
  const base = { runs: DAY, chosen: null, kept: null, sheetOpen: false, nowMs: at("15:40") };
  assert.equal(shownTripId(base), 2);
  // A later trip that the driver chose, today and still to come.
  assert.equal(shownTripId({ ...base, chosen: 4 }), 4);
  // Over, or of another day: only in Details.
  assert.equal(shownTripId({ ...base, chosen: 1 }), 2);
  assert.equal(shownTripId({ ...base, chosen: 77 }), 2);
  assert.equal(shownTripId({ ...base, chosen: 77, sheetOpen: true }), 77);

  const running = DAY.map((r) => (r.id === 2 ? { ...r, status: "on_route" as const } : r));
  assert.equal(shownTripId({ ...base, runs: running, chosen: 4, sheetOpen: true }), 4);
  assert.equal(shownTripId({ ...base, runs: running, chosen: 4 }), 2, "the buttons are for the trip under way");
});

test("shownTripId: a finished trip stays until 'Next trip', but never hides one under way", () => {
  const over = DAY.map((r) => (r.id === 2 ? { ...r, status: "completed" as const } : r));
  const base = { runs: over, chosen: null, kept: 2, sheetOpen: false, nowMs: at("16:28") };
  assert.equal(shownTripId(base), 2);
  assert.equal(shownTripId({ ...base, chosen: 2 }), 2);
  assert.equal(shownTripId({ ...base, kept: null }), 3);
  const other = over.map((r) => (r.id === 3 ? { ...r, status: "boarding" as const } : r));
  assert.equal(shownTripId({ ...base, runs: other }), 3);
});

test("ejeepTripState: one state for each trip status; no duty never hides a trip under way", () => {
  assert.equal(ejeepTripState({ onDuty: false, status: null }), "off_duty");
  assert.equal(ejeepTripState({ onDuty: false, status: "scheduled" }), "off_duty");
  assert.equal(ejeepTripState({ onDuty: true, status: null }), "no_run");
  assert.equal(ejeepTripState({ onDuty: true, status: "scheduled" }), "scheduled");
  for (const onDuty of [true, false]) {
    assert.equal(ejeepTripState({ onDuty, status: "boarding" }), "boarding");
    assert.equal(ejeepTripState({ onDuty, status: "on_route" }), "on_route");
    assert.equal(ejeepTripState({ onDuty, status: "completed" }), "finished");
    assert.equal(ejeepTripState({ onDuty, status: "cancelled" }), "finished");
  }
});

test("timeHint: when boarding opens and when the trip may leave", () => {
  assert.equal(timeHint(DAY[1], at("15:10")), "Boarding opens 3:30 PM");
  assert.equal(timeHint(DAY[1], at("15:30")), null);
  assert.equal(timeHint({ ...DAY[1], status: "boarding" }, at("15:40")), "You can leave at 4:00 PM");
  assert.equal(timeHint({ ...DAY[1], status: "boarding" }, at("16:00")), null);
  assert.equal(timeHint({ ...DAY[1], status: "on_route" }, at("15:40")), null);
});

// --- The buttons -------------------------------------------------------------------------------

const bar = (over: Partial<EjeepBarInput> = {}) =>
  ejeepBar({
    state: "on_route",
    onDuty: true,
    run: { ...DAY[1], status: "on_route" },
    load: load(12),
    nextRun: DAY[2],
    nowMs: at("15:40"),
    serviceOn: true,
    pastStop: false,
    ...over,
  });

test("ejeepBar: one button for each state", () => {
  const scheduled = DAY[1];
  const boarding = { ...DAY[1], status: "boarding" as const };
  const main = (over: Partial<EjeepBarInput>) => {
    const { main: m } = bar(over);
    return m && [m.action, m.title];
  };
  assert.deepEqual(main({ state: "off_duty", onDuty: false, run: scheduled }), ["start_duty", "Start duty"]);
  assert.deepEqual(main({ state: "no_run", run: null }), ["end_duty", "On duty"]);
  assert.deepEqual(main({ state: "scheduled", run: scheduled }), ["boarding", "Open boarding"]);
  assert.deepEqual(main({ state: "boarding", run: boarding }), ["start", "Start trip"]);
  assert.deepEqual(main({}), ["arrive", "Arrived at Cabatacan"]);
  assert.deepEqual(main({ run: { ...DAY[1], status: "on_route", currentStopIndex: 2 } }), ["arrive", "Arrived at ASC · End trip"]);
  assert.deepEqual(main({ state: "finished" }), ["next_trip", "Next trip: 4:30 PM · ASC → Pudtol"]);
  assert.deepEqual(main({ state: "finished", nextRun: null }), ["end_duty", "On duty"]);
});

/** The evening: every trip of the day was driven. */
const DRIVEN = DAY.map((trip) => ({ ...trip, status: "completed" as const }));

test("isDayOver: on duty, no trip under way, and none to come today", () => {
  const over = (i: object = {}) =>
    isDayOver({ state: "finished", onDuty: true, runs: DRIVEN, run: DRIVEN[3], view: "fresh", nowMs: at("17:40"), ...i });
  assert.equal(over(), true);
  // Duty started again after the last trip.
  assert.equal(over({ state: "no_run", run: null }), true);
  assert.equal(over({ view: "saved" }), true, "without signal, from the trips kept on the phone");
  // The list still says that this trip is on the road.
  assert.equal(over({ runs: [...DRIVEN.slice(0, 3), { ...DAY[3], status: "on_route" }] }), true);
  assert.equal(over({ onDuty: false }), false);
  // The last trip leaves at 5:00 PM.
  const later = { runs: [...DRIVEN.slice(0, 3), DAY[3]], run: DRIVEN[2] };
  assert.equal(over({ ...later, nowMs: at("16:50") }), false);
  assert.equal(over({ ...later, nowMs: at("17:15") }), false, "late, but it can still leave");
  assert.equal(over({ state: "scheduled", runs: DAY, run: DAY[1] }), false, "before a trip");
  assert.equal(over({ state: "on_route", run: { ...DAY[3], status: "on_route" } }), false);
  // Nobody knows, or the office has not put in today's trips.
  for (const view of ["loading", "error", "no_signal", "saved", "fresh"] as const) {
    assert.equal(over({ state: "no_run", run: null, runs: [], view }), false, view);
  }
});

test("after the day's last trip a line says so, and the one big button ends the duty", () => {
  const finished = { state: "finished" as const, run: DRIVEN[3], nextRun: null };
  for (const after of [finished, { state: "no_run" as const, run: null, nextRun: null }]) {
    const end = bar({ ...after, dayOver: true });
    assert.deepEqual(end.main, { action: "end_duty", title: "End duty", toggle: false, slim: false, highlighted: true, disabled: false });
    assert.deepEqual([end.hint, end.duty, end.hops], ["No more trips today", null, null]);
    // The line says it once.
    assert.deepEqual(strips({ ...after, hasNextRun: false, dayOver: true }).filter(([, value]) => value === end.hint), []);
    // As long as nobody knows, the switch stays.
    const open = bar({ ...after, dayOver: false });
    assert.deepEqual([open.main?.title, open.main?.toggle, open.hint], ["On duty", true, null]);
  }
  assert.deepEqual(strips({ ...finished, load: load(0, { carried: 12 }), hasNextRun: false, dayOver: true }), [["Trip finished", "12 passengers"]]);
  // Off duty the big switch is for starting.
  const off = bar({ ...finished, onDuty: false });
  assert.deepEqual([off.main?.action, off.main?.toggle], ["start_duty", true]);
});

test("wiring: the panel knows when the day is over, and the bar draws a button then", () => {
  const panel = read(PANEL);
  assert.match(panel, /const dayOver = isDayOver\(\{ state, onDuty, runs, run, view: todaysView, nowMs \}\);/);
  assert.equal(panel.match(/^ {4}dayOver,$/gm)?.length, 2, "for the buttons and for the cards");
  const view = read(BAR);
  assert.match(view, /\{main\?\.toggle && \(\s*<OnlineButton/);
  assert.match(view, /\{main && !main\.toggle && \([\s\S]{0,60}<Button\s+title=\{main\.title\}/);
  // It shows that the request is on its way, like the switch.
  assert.match(view, /loading=\{main\.action === "end_duty" \? duty\.busy : busy\}/);
});

test("ejeepBar: after a trip the button says it when the next one is late", () => {
  // DAY[2] leaves at 4:30 PM.
  const title = (time: string) => bar({ state: "finished", nowMs: at(time) }).main?.title;
  assert.equal(title("16:30"), "Next trip: 4:30 PM · ASC → Pudtol");
  assert.equal(title("16:31"), "Next trip: 4:30 PM, late");
  // What a screen reader says is the title: no other words are given to the button.
  assert.match(read("../components/ejeep/EjeepBottomBar.tsx"), /<Button\s+title=\{main\.title\}/);
  assert.match(read("../components/ui/Button.tsx"), /accessibilityLabel=\{accessibilityLabel \?\? title\}/);
});

test("ejeepBar: 'Arrived' is slim, and turns lime when its stop is behind", () => {
  assert.deepEqual([bar().main?.slim, bar().main?.highlighted], [true, false]);
  assert.equal(bar({ pastStop: true }).main?.highlighted, true);
});

test("ejeepBar: hop buttons only while boarding or on the road, and only the count can lock them", () => {
  const boarding = { state: "boarding" as const, run: { ...DAY[1], status: "boarding" as const } };
  for (const over of [{}, boarding, { onDuty: false }, { ...boarding, onDuty: false }]) {
    assert.deepEqual(bar(over).hops, { onTitle: "＋ 1 hopped on", onDisabled: false, offDisabled: false, note: null });
  }
  for (const state of ["off_duty", "no_run", "scheduled", "finished"] as const) assert.equal(bar({ state }).hops, null);
  assert.equal(bar({ load: load(0) }).hops?.offDisabled, true);
  // The trip's list was never loaded: count all the same.
  assert.deepEqual(bar({ load: null }).hops, { onTitle: "＋ 1 hopped on", onDisabled: false, offDisabled: false, note: null });
});

test("ejeepBar: full, also when the last places are kept for bookings", () => {
  assert.deepEqual(bar({ load: load(29) }).hops, { onTitle: "Full", onDisabled: true, offDisabled: false, note: null });
  const held = (onBoard: number) => bar({ load: load(onBoard, { placesFree: 0, full: true }) }).hops?.note;
  assert.equal(held(27), "2 places are kept for bookings");
  assert.equal(held(28), "1 place is kept for a booking");
});

test("ejeepBar: off duty in the middle of a trip, the driver still counts and can start duty", () => {
  const road = bar({ onDuty: false });
  assert.deepEqual([road.main?.action, road.duty], ["arrive", "start_duty"]);
  const boarding = bar({ onDuty: false, state: "boarding", run: { ...DAY[1], status: "boarding" } });
  assert.deepEqual([boarding.main?.action, boarding.duty], ["start_duty", null]);
});

test("ejeepBar: End duty is small before and after a trip, and not there during one", () => {
  assert.equal(bar({ state: "scheduled", run: DAY[1] }).duty, "end_duty");
  assert.equal(bar({ state: "finished" }).duty, "end_duty");
  assert.equal(bar().duty, null);
  assert.equal(bar({ state: "boarding", run: { ...DAY[1], status: "boarding" } }).duty, null);
  assert.equal(bar({ state: "no_run", run: null }).duty, null, "the big switch does it");
});

test("ejeepBar: too early only says when; the server decides", () => {
  const early = bar({ state: "scheduled", run: DAY[1], nowMs: at("15:10") });
  assert.deepEqual([early.hint, early.main?.disabled], ["Boarding opens 3:30 PM", false]);
  const start = bar({ state: "boarding", run: { ...DAY[1], status: "boarding" }, nowMs: at("15:40") });
  assert.deepEqual([start.hint, start.main?.disabled], ["You can leave at 4:00 PM", false]);
  const off = bar({ state: "scheduled", run: DAY[1], serviceOn: false });
  assert.equal(off.main?.disabled, true);
  assert.match(off.hint ?? "", /office/);
});

test("barKey: changes whenever another button comes under the finger, not when only the count changes", () => {
  const key = (over: Partial<EjeepBarInput> = {}) => barKey(2, over.state ?? "on_route", bar(over));
  const boarding = { state: "boarding" as const, run: { ...DAY[1], status: "boarding" as const } };
  // "Start duty" becomes "Start trip" in the same place.
  assert.notEqual(key({ ...boarding, onDuty: false }), key(boarding));
  // The small "Start duty" goes away, and "Arrived at" comes down to where it was.
  assert.notEqual(key({ onDuty: false }), key());
  assert.notEqual(key({ state: "finished", nextRun: null }), key({ state: "finished" }));
  assert.notEqual(barKey(3, "on_route", bar()), key());
  assert.equal(key({ load: load(13) }), key());
  assert.equal(key({ load: load(29) }), key());
});

// --- What it says --------------------------------------------------------------------------------

const strips = (over: Partial<Parameters<typeof ejeepStrips>[0]> = {}) =>
  ejeepStrips({
    state: "on_route",
    run: { ...DAY[1], status: "on_route" },
    late: false,
    load: load(12),
    counted: true,
    next: { text: "2 · Cabatacan" },
    notMarked: 0,
    booked: null,
    noTrip: "No more trips today",
    hasNextRun: true,
    ...over,
  }).map(({ label, value }) => [label, value]);

test("ejeepStrips: the next trip before it, on board and next during it, the total after it", () => {
  assert.deepEqual(strips({ state: "off_duty", run: DAY[1] }), [["Next trip", "4:00 PM · Pudtol → ASC"]]);
  assert.deepEqual(strips({ state: "scheduled", run: DAY[1], late: true }), [["Next trip", "4:00 PM · Pudtol → ASC"]]);
  assert.deepEqual(strips({ state: "no_run", run: null }), [["Next trip", "No more trips today"]]);
  assert.deepEqual(strips({ state: "off_duty", run: null, noTrip: "No trips today" }), [["Next trip", "No trips today"]]);
  assert.deepEqual(strips(), [["On board", "12 of 29"], ["Next", "2 · Cabatacan"]]);
  assert.deepEqual(strips({ load: null, next: null }), [["On board", "–"]]);
  assert.deepEqual(strips({ state: "finished", load: load(0, { carried: 23 }) }), [["Trip finished", "23 passengers"]]);
  assert.deepEqual(strips({ state: "finished", load: load(0, { carried: 1 }) }), [["Trip finished", "1 passenger"]]);
});

test("ejeepStrips: before boarding opens, how many people booked the next trip", () => {
  const trip = ["Next trip", "4:00 PM · Pudtol → ASC"];
  for (const state of ["scheduled", "off_duty"] as const) {
    assert.deepEqual(strips({ state, run: DAY[1], booked: 6 }), [trip, ["Booked", "6 people"]], state);
    assert.deepEqual(strips({ state, run: DAY[1], booked: 1 }), [trip, ["Booked", "1 person"]]);
    assert.deepEqual(strips({ state, run: DAY[1], booked: 0 }), [trip, ["Booked", "Nobody yet"]]);
    assert.deepEqual(strips({ state, run: DAY[1], booked: null }), [trip], "its list was never loaded");
  }
  // From then on the other cards say it.
  for (const status of ["boarding", "on_route"] as const) {
    assert.deepEqual(strips({ state: status, run: { ...DAY[1], status }, booked: 6 }), [["On board", "12 of 29"], ["Next", "2 · Cabatacan"]]);
  }
  assert.deepEqual(strips({ state: "finished", booked: 6 }).map(([label]) => label), ["Trip finished"]);
});

test("peopleBooked: places of the bookings that are still open; not known for a list that was never loaded", () => {
  const list = [
    booking(1, "Ana", { seats: [1, 2] }),
    booking(2, "Ben", { seats: [], standing: [1] }),
    booking(3, "Carl", { status: "cancelled" }),
    booking(4, "Dina", { status: "no_show" }),
  ];
  assert.equal(peopleBooked(list), 3);
  assert.equal(peopleBooked([]), 0);
  assert.equal(peopleBooked(undefined), null);
});

test("ejeepStrips: 'Late' is a word of its own, drawn in amber and spoken", () => {
  const next = (late: boolean) =>
    ejeepStrips({
      state: "scheduled",
      run: DAY[1],
      late,
      load: null,
      counted: true,
      next: null,
      notMarked: 0,
      booked: null,
      noTrip: "",
      hasNextRun: false,
    })[0];
  assert.equal(next(true).warning, "Late");
  assert.equal(next(false).warning, undefined);
  const shell = read("../components/home/DriverMapHome.tsx");
  const strip = shell.slice(shell.indexOf("function Strip("), shell.indexOf("const floating"));
  assert.match(strip, /<Text style=\{\{ color: colors\.warning \}\}>\{strip\.warning\}<\/Text>/);
  assert.match(strip, /accessibilityLabel=\{\[strip\.label, strip\.warning, strip\.value\]\.filter\(Boolean\)\.join\(", "\)\}/);
});

test("ejeepStrips: a booking nobody answered is said, and blocks nothing", () => {
  assert.deepEqual(strips({ notMarked: 1 })[1], ["Next", "2 · Cabatacan\n1 not marked"]);
  assert.equal(bar().main?.disabled, false);
});

test("ejeepStrips: no total that is not known, and a cancelled trip is not 'finished'", () => {
  const over = { state: "finished" as const, run: { ...DAY[1], status: "completed" as const } };
  // An old server never got the hops.
  assert.deepEqual(strips({ ...over, counted: false }), [["Trip finished", "4:00 PM · Pudtol → ASC"]]);
  assert.deepEqual(strips({ ...over, hasNextRun: false })[1], ["Next trip", "No more trips today"]);
  assert.deepEqual(strips({ ...over, run: { ...DAY[1], status: "cancelled" } })[0], ["Trip cancelled", "4:00 PM · Pudtol → ASC"]);
});

test("noTripText: 'No trips' only when the server said so", () => {
  assert.equal(noTripText({ view: "fresh", trips: 0 }), "No trips today");
  assert.equal(noTripText({ view: "fresh", trips: 3 }), "No more trips today");
  assert.equal(noTripText({ view: "saved", trips: 3 }), "No more trips today");
  assert.match(noTripText({ view: "saved", trips: 0 }), /^No signal/);
  assert.match(noTripText({ view: "no_signal", trips: 0 }), /^No signal/);
  assert.equal(noTripText({ view: "loading", trips: 0 }), "Loading trips…");
  assert.equal(noTripText({ view: "error", trips: 0 }), "Trips could not be loaded.");
});

test("ejeepPill: duty, then the trip; no signal comes first", () => {
  const pill = { onDuty: true, noSignal: false, direction: "to_asc" };
  assert.equal(ejeepPill({ ...pill, state: "scheduled" }).text, "On duty");
  assert.equal(ejeepPill({ ...pill, state: "off_duty", onDuty: false }).text, "Off duty");
  assert.equal(ejeepPill({ ...pill, state: "boarding" }).text, "Boarding · Pudtol → ASC");
  assert.equal(ejeepPill({ ...pill, state: "on_route", direction: "to_pudtol" }).text, "Running · ASC → Pudtol");
  const gone = ejeepPill({ ...pill, state: "on_route", noSignal: true });
  assert.deepEqual([gone.text, gone.tone], ["No signal · Running · Pudtol → ASC", "warning"]);
  // Nobody sees the e-jeep then, so that is what it says.
  const off = ejeepPill({ ...pill, state: "on_route", onDuty: false });
  assert.deepEqual([off.text, off.dot], ["Off duty · Pudtol → ASC", "off"]);
});

test("undoText: what the tap was", () => {
  const tap = (action: object) => ({ tapId: "t", runId: 2, at: 0, ...action }) as RunTap;
  assert.equal(undoText({ tap: tap({ kind: "on" }), count: 1 }), "1 hopped on");
  assert.equal(undoText({ tap: tap({ kind: "on" }), count: 3 }), "3 hopped on");
  assert.equal(undoText({ tap: tap({ kind: "off" }), count: 2 }), "2 got off");
  assert.equal(undoText({ tap: arrive(2, 1), count: 1 }), "Arrived at Payanan");
  assert.equal(undoText({ tap: tap({ kind: "board", reservationId: 1, name: "Ana Reyes", places: 1 }), count: 2 }), "Ana hopped on");
  assert.equal(undoText({ tap: tap({ kind: "no_show", reservationId: 1, name: "Ana Reyes", places: 1 }), count: 1 }), "Ana not here");
});

test("ejeepHomeNotice: at most one, the one the driver can do something about first", () => {
  const none = {
    refused: false, error: false, lost: false, locationOff: false, waiting: false,
    refreshFailed: false, needsAlwaysLocation: false, isOnline: true, positionKnown: true,
  };
  assert.equal(ejeepHomeNotice(none), null);
  const order = ["refused", "error", "lost", "locationOff", "waiting", "refreshFailed", "needsAlwaysLocation"] as const;
  const names = ["refused", "error", "lost", "location_off", "waiting", "refresh_failed", "always_location"];
  order.forEach((key, i) => {
    const all = Object.fromEntries(order.slice(i).map((k) => [k, true]));
    assert.equal(ejeepHomeNotice({ ...none, ...all }), names[i], key);
  });
  assert.equal(ejeepHomeNotice({ ...none, isOnline: false, positionKnown: false }), "no_position");
});

// --- What is ahead -------------------------------------------------------------------------------

const ahead = (over: Partial<Parameters<typeof nextOnRoute>[0]> = {}) =>
  nextOnRoute({
    run: { ...DAY[1], status: "on_route" },
    reservations: [],
    line: ROAD,
    me: point(18.2),
    ...over,
  })?.text;

test("nextOnRoute: the next stop, how far it is, and its bookings", () => {
  assert.equal(ahead(), "2 · Cabatacan · 1.1 km");
  assert.equal(ahead({ reservations: [booking(1, "Ana"), booking(2, "Ben", { seats: [2, 3] })] }), "2 · Cabatacan · 1.1 km · 3 booked");
  // Not who is on board, cancelled, or waits at a later stop.
  const others = [booking(1, "Ana", { status: "boarded" }), booking(2, "Ben", { status: "cancelled" }), booking(3, "Carl", { pickupIndex: 2 })];
  assert.equal(ahead({ reservations: others }), "2 · Cabatacan · 1.1 km");
  assert.equal(ahead({ run: { ...DAY[1], status: "on_route", currentStopIndex: 3 } }), undefined);
});

test("nextOnRoute: along the road, not across the fields; 'here' at the stop", () => {
  // The road leaves the straight way north, 1.1 km to the east, and comes back.
  const detour = [point(18.2), { latitude: 18.2, longitude: 121.31 }, { latitude: 18.21, longitude: 121.31 }, point(18.21), point(18.23)];
  assert.equal(ahead({ line: detour }), "2 · Cabatacan · 3.2 km");
  assert.equal(ahead({ me: point(18.2082) }), "2 · Cabatacan · 200 m");
  assert.equal(ahead({ me: point(18.2099) }), "2 · Cabatacan · here");
  assert.equal(ahead({ me: point(18.2101), reservations: [booking(1, "Ana")] }), "2 · Cabatacan · here · 1 booked");
});

test("nextOnRoute: no distance without a position, a road or a pin, away from the road, or past the stop", () => {
  const plain = "2 · Cabatacan";
  assert.equal(ahead({ me: null }), plain);
  assert.equal(ahead({ line: null }), plain);
  assert.equal(ahead({ me: { latitude: 18.2, longitude: 121.31 } }), plain, "1 km beside the road");
  assert.equal(ahead({ me: point(18.2112) }), plain, "'Arrived' was not tapped");
  const stops = STOPS.map((s, i) => (i === 1 ? { ...s, lat: null, lon: null } : s));
  assert.equal(ahead({ run: { ...DAY[1], status: "on_route", stops } }), plain);
});

test("nextOnRoute: a passenger on the road before the next stop comes first, with metres", () => {
  // 0.00108 degrees north is 120 m.
  const ana = booking(1, "Ana Reyes", { pickupIndex: 0, pickup: spot(18.20108) });
  assert.equal(ahead({ reservations: [ana] }), "Ana · 120 m ahead");
  assert.equal(ahead({ reservations: [{ ...ana, passengerName: null }] }), "Passenger · 120 m ahead");
  // No position: the stop, without metres.
  assert.equal(ahead({ reservations: [ana], me: null }), "2 · Cabatacan · 1 booked");
  // Behind the e-jeep: not ahead any more.
  assert.equal(ahead({ reservations: [ana], me: point(18.204) }), "2 · Cabatacan · 670 m");
  // Past the next stop: that stop is first.
  const ben = booking(2, "Ben", { pickupIndex: 1, pickup: spot(18.215) });
  assert.equal(ahead({ reservations: [ben] }), "2 · Cabatacan · 1.1 km");
});

test("nextOnRoute: without a road nobody can say 'ahead', only how far", () => {
  const ana = booking(1, "Ana Reyes", { pickupIndex: 0, pickup: spot(18.20108) });
  assert.equal(ahead({ reservations: [ana], line: null }), "Ana · 120 m away");
  assert.equal(ahead({ reservations: [ana], line: null, me: point(18.2011) }), "Ana · here");
});

test("nextOnRoute: while boarding, who gets on here", () => {
  const here = booking(1, "Ana", { pickupIndex: 0 });
  assert.equal(ahead({ run: { ...DAY[1], status: "boarding" }, reservations: [here] }), "1 · Pudtol Terminal · here · 1 booked");
});

test("nextOnRoute: a next stop without a map pin does not break it", () => {
  const stops = STOPS.map((s, i) => (i === 1 ? { ...s, lat: null, lon: null } : s));
  const road = { ...DAY[1], status: "on_route" as const, stops };
  assert.equal(ahead({ run: road }), "2 · Cabatacan");
  const ana = booking(1, "Ana", { pickupIndex: 0, pickup: spot(18.20108) });
  assert.equal(ahead({ run: road, reservations: [ana] }), "Ana · 120 m ahead");
  const later = booking(2, "Ben", { pickupIndex: 1, pickup: spot(18.215) });
  assert.equal(ahead({ run: road, reservations: [later] }), "2 · Cabatacan", "Ben may be after the stop");
});

test("unmarkedBookings: who was passed without an answer", () => {
  const input = { run: { ...DAY[1], status: "on_route" as const, currentStopIndex: 1 }, line: ROAD, me: point(18.212) };
  const names = (reservations: FixedLoopReservation[], over: object = {}) =>
    unmarkedBookings({ ...input, reservations, ...over }).map((r) => r.passengerName);
  const atStop = booking(1, "Ana", { pickupIndex: 1 });
  const next = booking(2, "Ben", { pickupIndex: 2 });
  const behind = booking(3, "Carl", { pickupIndex: 1, pickup: spot(18.2105) });
  const onTheWay = booking(4, "Dina", { pickupIndex: 1, pickup: spot(18.216) });
  assert.deepEqual(names([atStop, next, behind, onTheWay]), ["Ana", "Carl"]);
  // Without a position only the stops say who was passed.
  assert.deepEqual(names([atStop, behind, onTheWay, booking(5, "Ella", { pickupIndex: 0 })], { me: null }), ["Ana", "Ella"]);
  assert.deepEqual(names([{ ...atStop, status: "no_show" }]), []);
  assert.deepEqual(names([atStop], { run: { ...input.run, status: "boarding" } }), [], "they may still come");
});

test("pastNextStop: more than 150 m behind, along the road", () => {
  const road = { ...DAY[1], status: "on_route" as const };
  assert.equal(pastNextStop({ run: road, line: ROAD, me: point(18.2095) }), false);
  assert.equal(pastNextStop({ run: road, line: ROAD, me: point(18.211) }), false, "110 m");
  assert.equal(pastNextStop({ run: road, line: ROAD, me: point(18.2115) }), true, "167 m");
  // Nobody can say "past" without a road, a position or a pin.
  assert.equal(pastNextStop({ run: road, line: null, me: point(18.2115) }), false);
  assert.equal(pastNextStop({ run: road, line: ROAD, me: null }), false);
  assert.equal(pastNextStop({ run: { ...road, status: "boarding" }, line: ROAD, me: point(18.2115) }), false);
});

test("ejeepLguStops: numbers of the trip, and who is booked at each stop", () => {
  const stops = STOPS.map((s, i) => (i === 2 ? { ...s, lat: null, lon: null } : s));
  const road = { ...DAY[1], stops, status: "on_route" as const, currentStopIndex: 1 };
  const people = [
    booking(1, "Ana", { pickupIndex: 3, seats: [1, 2] }),
    // On the road: that is not at the stop.
    booking(2, "Ben", { pickupIndex: 3, pickup: spot(18.22) }),
    booking(3, "Carl", { pickupIndex: 3, status: "boarded" }),
  ];
  const pins = ejeepLguStops(road, people);
  assert.deepEqual(pins.map((p) => [p.ordinal, p.state, p.badge]), [[1, "passed", null], [2, "lastReached", null], [4, "later", 2]]);
  assert.deepEqual(ejeepLguStops({ ...road, status: "boarding", currentStopIndex: 0 }, []).map((p) => p.state), ["next", "later", "later"]);
  assert.deepEqual(ejeepLguStops({ ...road, stops: STOPS }, []).map((p) => p.state), ["passed", "lastReached", "next", "later"]);
});

// --- Trip details ---------------------------------------------------------------------------------

const NEW_SERVER = { boardsAnywhere: true, canEndTrip: true };
const OLD_SERVER = { boardsAnywhere: false, canEndTrip: false };
const sheet = (over: Partial<Parameters<typeof sheetPassengers>[0]> = {}) => {
  const { groups, done } = sheetPassengers({
    run: { ...DAY[1], status: "on_route" as const, currentStopIndex: 1 },
    reservations: [],
    rules: NEW_SERVER,
    justTapped: null,
    ...over,
  });
  const names = (rows: { booking: FixedLoopReservation }[]) => rows.map((r) => r.booking.passengerName).join(", ");
  return { groups, done, lines: groups.map((g) => `${g.title}: ${names(g.rows)}`), doneNames: names(done) };
};
const actionsOf = (b: FixedLoopReservation, over: object = {}) => {
  const { groups, done } = sheet({ reservations: [b], ...over });
  return [...groups.flatMap((g) => g.rows), ...done][0].actions;
};

test("sheetPassengers: who gets on now and next, who is on board, then the later stops; the rest is done", () => {
  const list = sheet({
    reservations: [
      booking(1, "Later", { pickupIndex: 3, dropoffIndex: 4 }),
      booking(2, "Next", { pickupIndex: 2 }),
      booking(3, "On board", { status: "boarded", dropoffIndex: 3 }),
      booking(4, "Forgotten", { pickupIndex: 0 }),
      booking(5, "Gone", { status: "completed" }),
      booking(6, "Cancelled", { status: "cancelled" }),
      booking(7, "Off first", { status: "boarded", dropoffIndex: 2 }),
      booking(8, "Not here", { status: "no_show" }),
    ],
  });
  assert.deepEqual(list.lines, [
    "To get on now and next: Forgotten, Next",
    "On board: Off first, On board",
    "To get on at 4 · ASC: Later",
  ]);
  assert.equal(list.doneNames, "Gone, Cancelled, Not here");
});

test("sheetPassengers: before it leaves, only who gets on here is 'now'", () => {
  const list = sheet({
    run: { ...DAY[1], status: "boarding" },
    reservations: [booking(1, "Ben", { pickupIndex: 1 }), booking(2, "Ana", { pickupIndex: 0 })],
  });
  assert.deepEqual(list.lines, ["To get on now: Ana", "To get on at 2 · Cabatacan: Ben"]);
  // A trip that has not opened yet has no "now".
  assert.deepEqual(sheet({ run: DAY[1], reservations: [booking(2, "Ana", { pickupIndex: 0 })] }).lines, [
    "To get on at 1 · Pudtol Terminal: Ana",
  ]);
});

test("sheetPassengers: what the driver can answer for each passenger", () => {
  const boarding = { run: { ...DAY[1], status: "boarding" as const } };
  const ana = booking(1, "Ana", { pickupIndex: 1 });
  assert.deepEqual(actionsOf(ana), ["board", "no_show"]);
  // Nobody is "not here" before the e-jeep leaves.
  assert.deepEqual(actionsOf(ana, boarding), ["board"]);
  // R10: a row can say who got off.
  assert.deepEqual(actionsOf({ ...ana, status: "boarded" }), ["off"]);
  // "Not here" by mistake: from the Done list, also later.
  assert.deepEqual(actionsOf({ ...ana, status: "no_show" }), ["board"]);
  for (const status of ["completed", "cancelled"] as const) assert.deepEqual(actionsOf({ ...ana, status }), []);
  for (const status of ["scheduled", "completed", "cancelled"] as const) {
    assert.deepEqual(actionsOf(ana, { run: { ...DAY[1], status } }), [], status);
    assert.deepEqual(actionsOf({ ...ana, status: "no_show" }, { run: { ...DAY[1], status } }), [], status);
  }
});

test("sheetPassengers: an old server takes 'Hopped on' only at the booking's own stop", () => {
  const old = { rules: OLD_SERVER };
  assert.deepEqual(actionsOf(booking(1, "Ana", { pickupIndex: 1 }), old), ["board", "no_show"]);
  assert.deepEqual(actionsOf(booking(1, "Ana", { pickupIndex: 0 }), old), ["no_show"]);
  assert.deepEqual(actionsOf(booking(1, "Ana", { pickupIndex: 2 }), old), []);
  assert.deepEqual(actionsOf(booking(1, "Ana", { status: "no_show" }), old), []);
  // The trip's list is not loaded: nothing is known, so nothing is offered.
  assert.deepEqual(actionsOf(booking(1, "Ana"), { rules: null }), []);
});

test("sheetPassengers: a row stays in its place with Undo, so nothing moves under the finger", () => {
  const tap = (kind: "board" | "no_show", id: number) =>
    ({ tapId: "t", runId: 2, at: 0, kind, reservationId: id, name: "Ana", places: 1 }) as RunTap;
  const next = booking(2, "Ben", { pickupIndex: 2 });
  const ana = booking(1, "Ana", { pickupIndex: 1 });
  const missed = sheet({ reservations: [{ ...ana, status: "no_show" }, next], justTapped: { tap: tap("no_show", 1), before: "confirmed" } });
  assert.deepEqual(missed.lines, ["To get on now and next: Ana, Ben"]);
  assert.deepEqual(missed.groups[0].rows.map((r) => [r.undo, r.actions, r.state]), [[true, [], "Not here"], [false, ["board", "no_show"], "Booked"]]);
  const boarded = sheet({ reservations: [{ ...ana, status: "boarded" }], justTapped: { tap: tap("board", 1), before: "confirmed" } });
  assert.deepEqual(boarded.lines, ["To get on now and next: Ana"]);
  // Got off, by name.
  const off = { tapId: "t", runId: 2, at: 0, kind: "off", reservationId: 1 } as RunTap;
  const gone = sheet({ reservations: [{ ...ana, status: "completed" }], justTapped: { tap: off, before: "boarded" } });
  assert.deepEqual([gone.lines, gone.groups[0].rows[0].undo], [["On board: Ana"], true]);
  // A tap for nobody in the list has its Undo at the top only.
  const plain = sheet({ reservations: [ana], justTapped: { tap: { tapId: "t", runId: 2, at: 0, kind: "on" }, before: null } });
  assert.equal(plain.groups[0].rows[0].undo, false);
});

test("sheetPassengers: people of one booking get off one after the other, without waiting for Undo to go", () => {
  const off = { tapId: "t", runId: 2, at: 0, kind: "off", reservationId: 1 } as RunTap;
  const row = (over: Partial<FixedLoopReservation>) =>
    sheet({ reservations: [booking(1, "Ana", over)], justTapped: { tap: off, before: "boarded" } }).groups[0].rows[0];
  const left = row({ status: "boarded", seats: [7, 8] });
  assert.deepEqual([left.undo, left.actions, left.seats], [true, ["off"], "2 people · Seats 07, 08"]);
  // The last one is off.
  assert.deepEqual([row({ status: "completed" }).undo, row({ status: "completed" }).actions], [true, []]);
  // "Hopped on" by mistake is taken back with Undo, not with "Got off".
  const on = { tapId: "t", runId: 2, at: 0, kind: "board", reservationId: 1, name: "Ana", places: 2 } as RunTap;
  const boarded = sheet({ reservations: [booking(1, "Ana", { status: "boarded", seats: [7, 8] })], justTapped: { tap: on, before: "confirmed" } });
  assert.deepEqual(boarded.groups[0].rows[0].actions, []);
});

test("sheetPassengers: stop numbers only when both stops are on the map, else the server's words", () => {
  const ana = booking(1, "Ana", { pickup: { ...spot(18.21), label: "After Cabatacan", segment: 1 }, dropoffName: "ASC" });
  const place = (unpinned: number[]) => {
    const stops = STOPS.map((s, i) => (unpinned.includes(i) ? { ...s, lat: null, lon: null } : s));
    return sheet({ run: { ...DAY[1], status: "on_route", currentStopIndex: 1, stops }, reservations: [ana] }).groups[0].rows[0].place;
  };
  assert.equal(place([]), "Between stops 2 and 3 → ASC");
  assert.equal(place([0, 3]), "Between stops 2 and 3 → ASC");
  assert.equal(place([1]), "After Cabatacan → ASC");
  assert.equal(place([2]), "After Cabatacan → ASC");
});

test("sheetPassengers: where and how many, in words", () => {
  const row = (over: Partial<FixedLoopReservation>) => sheet({ reservations: [booking(1, "Ana Reyes", over)] }).groups[0].rows[0];
  assert.deepEqual([row({}).name, row({ dropoffName: "ASC" }).place], ["Ana Reyes", "Cabatacan → ASC"]);
  assert.equal(row({ dropoffName: "ASC", pickup: { ...spot(18.21), segment: 2 } }).place, "Between stops 3 and 4 → ASC");
  assert.equal(
    row({ dropoff: { kind: "tell_driver", lat: null, lon: null, label: "Anywhere (passenger tells the driver)", segment: null } }).place,
    "Cabatacan → passenger will tell you",
  );
  assert.equal(row({ passengerName: null }).name, "Passenger");
  assert.equal(row({ passengerName: null, source: "walk_in" }).name, "Walk-in");
  assert.equal(seatText({ seats: [7], standing: [] }), "Seat 07");
  assert.equal(seatText({ seats: [7, 12], standing: [3] }), "3 people · Seats 07, 12 · Standing 3");
  assert.equal(seatText({ seats: [], standing: [2] }), "Standing 2");
});

test("sheetPassengers: at the end, 'nobody marked it' is not 'not here'", () => {
  const over = { run: { ...DAY[1], status: "completed" as const } };
  const state = (noShowSource: "driver" | "run_end") =>
    sheet({ ...over, reservations: [booking(1, "Ana", { status: "no_show", noShowSource })] }).done[0].state;
  assert.deepEqual([state("driver"), state("run_end")], ["Not here", "Not marked"]);
});

test("endTripQuestion: says who is still on board and which bookings end", () => {
  const ask = (onBoard: number, open: number) => endTripQuestion({ load: load(onBoard), openBookings: open });
  assert.match(ask(0, 0).title, /^End this trip\?$/);
  assert.equal(ask(0, 0).body, "Nobody is on board. You can't open this trip again.");
  assert.equal(ask(1, 0).body, "1 person is still on board. End it only when everyone has got off. You can't open this trip again.");
  assert.match(ask(12, 2).body, /^12 people are still on board\..* 2 bookings not marked will be closed\./);
  assert.match(ask(0, 1).body, /1 booking not marked will be closed\./);
  assert.match(endTripQuestion({ load: null, openBookings: 0 }).body, /^End it only when everyone has got off\./);
});

test("cancelTripQuestion: names the trip, because Details can show another one", () => {
  const { title, body } = cancelTripQuestion(DAY[1], "2026-12-28");
  assert.equal(title, "Cancel this trip?");
  assert.equal(
    body,
    "4:00 PM · Pudtol → ASC. Do this only when nobody is on board. Every booking on this trip will be cancelled.",
  );
  // Another day's trip has the same times.
  assert.match(cancelTripQuestion(DAY[1], "2026-12-27").body, /^[^.]*28[^.]*4:00 PM · Pudtol → ASC\. /);
});

// --- Boarding, start and cancel --------------------------------------------------------------------

test("tooEarlyText: what the phone can say itself while its hint says that boarding is not open yet", () => {
  assert.equal(tooEarlyText(DAY[1], at("15:10")), "Too early. Boarding opens 3:30 PM.");
  assert.equal(tooEarlyText(DAY[1], at("15:30")), null);
  assert.equal(tooEarlyText({ ...DAY[1], status: "boarding" }, at("15:10")), null);
});

test("boardingRefusal: the server's 'too early' in the same words, everything else as it is", () => {
  const server = "Open boarding within 30 minutes of this departure on its scheduled date.";
  const tooEarly = { text: "Too early. Boarding opens 3:30 PM.", early: true };
  assert.deepEqual(boardingRefusal(DAY[1], "2026-12-28", server, at("15:10")), tooEarly);
  // The clock of this phone is ahead of the server's.
  assert.deepEqual(boardingRefusal(DAY[1], "2026-12-28", server, at("15:40")), tooEarly);
  // A trip of an earlier day is not too early.
  assert.deepEqual(boardingRefusal(DAY[1], "2026-12-29", server, at("15:40")), { text: server, early: false });
  const other = "This trip is unavailable.";
  assert.deepEqual(boardingRefusal(DAY[1], "2026-12-28", other, at("15:10")), { text: other, early: false });
  // The app knows the sentence by its start: the server must still say it.
  const api = readFileSync(new URL("../../api-server/src/routes/fixed-loop.ts", import.meta.url), "utf8");
  assert.ok(api.includes(`"${server}"`));
});

test("boardingRefusal: only without signal the phone's own clock says that it is too early", () => {
  const refusal = (refused: string, time: string) => boardingRefusal(DAY[1], "2026-12-28", refused, at(time));
  for (const noSignal of [OFFLINE_ACTION_MESSAGE, SAVING_LAST_TRIP]) {
    assert.deepEqual(refusal(noSignal, "15:10"), { text: "Too early. Boarding opens 3:30 PM.", early: true });
    assert.deepEqual(refusal(noSignal, "15:30"), { text: noSignal, early: false });
  }
  // The server may have opened it: this phone's clock can be behind.
  assert.deepEqual(refusal(NO_ANSWER_MESSAGE, "15:10"), { text: NO_ANSWER_MESSAGE, early: false });
});

test("wiring: 'Open boarding' always asks the server, and 'Too early' goes when it is time", () => {
  const panel = readFileSync(new URL("../components/FixedLoopOperatorPanel.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const act = panel.slice(panel.indexOf("const act = async"), panel.indexOf("const askCancel"));
  // The clock of this phone may be behind the server's: it stops nothing.
  assert.doesNotMatch(act.slice(0, act.indexOf("sendTripControl(")), /tooEarlyText|Date\.now\(\)/);
  assert.match(
    act,
    /\.\.\.\(action === "boarding" \? boardingRefusal\(run, today, result\.refused, Date\.now\(\)\) : \{ text: result\.refused \}\)/,
  );
  assert.match(panel, /const stillEarly = !!run && tooEarlyText\(run, nowMs\) !== null;/);
  assert.match(panel, /setRefusal\(\(shown\) => \(shown\?\.early \? null : shown\)\)/);
});

const control = (over: Partial<Parameters<typeof sendTripControl>[0]> = {}) => {
  const calls: string[] = [];
  const result = sendTripControl({
    action: "boarding",
    unsent: () => 0,
    flush: async () => (calls.push("flush"), true),
    offline: () => false,
    send: async () => (calls.push("send"), { run: DAY[1] }),
    ...over,
  });
  return { result, calls };
};

test("sendTripControl: the waiting taps go first, then the step", async () => {
  const { result, calls } = control();
  assert.deepEqual(await result, { run: DAY[1] });
  assert.deepEqual(calls, ["flush", "send"]);
});

test("sendTripControl: no signal is a sentence, and nothing is sent later", async () => {
  const gone = control({ offline: () => true });
  assert.deepEqual(await gone.result, { refused: OFFLINE_ACTION_MESSAGE });
  assert.deepEqual(gone.calls, ["flush"]);
  // The last trip's taps are still on the phone.
  const last = control({ unsent: () => 2, flush: async () => false });
  assert.deepEqual(await last.result, { refused: SAVING_LAST_TRIP });
  assert.deepEqual(last.calls, []);
  assert.deepEqual(await control({ action: "start", unsent: () => 2, flush: async () => false }).result, { refused: OFFLINE_ACTION_MESSAGE });
});

test("sendTripControl: the server's refusal comes back as its sentence; so does no answer at all", async () => {
  const refusal = Object.assign(new Error("HTTP 409"), { status: 409, data: { error: "Wait until the published departure time before starting." } });
  assert.deepEqual(await control({ action: "start", send: () => Promise.reject(refusal) }).result, {
    refused: "Wait until the published departure time before starting.",
  });
  const silent = await control({ send: () => new Promise(() => {}), sendMs: 5 }).result;
  assert.match("refused" in silent ? silent.refused : "", /No answer yet/);
  // A Wi-Fi sign-in page also comes with status 200.
  const page = await control({ send: async () => "<html>" as never }).result;
  assert.match("refused" in page ? page.refused : "", /No answer yet/);
});

test("sendTripControl: ending a trip also sends the waiting taps first", async () => {
  const end = control({ action: "finish" });
  assert.deepEqual([await end.result, end.calls], [{ run: DAY[1] }, ["flush", "send"]]);
  const waiting = control({ action: "finish", unsent: () => 1, flush: async () => false });
  assert.deepEqual([await waiting.result, waiting.calls], [{ refused: OFFLINE_ACTION_MESSAGE }, []]);
});

test("acceptsTouch: a double tap does not press the button that comes in its place", () => {
  assert.equal(acceptsTouch(1_000, 1_250), false);
  assert.equal(acceptsTouch(1_000, 1_599), false);
  assert.equal(acceptsTouch(1_000, 1_600), true);
});

// --- Wiring ------------------------------------------------------------------------------------------

const PANEL = "../components/FixedLoopOperatorPanel.tsx";
const BAR = "../components/ejeep/EjeepBottomBar.tsx";

test("wiring: the taps are read where the trip is read, and 'Arrived' goes through the tap list", () => {
  const panel = read(PANEL);
  assert.match(panel, /useGetFixedLoopManifest\(/);
  assert.match(panel, /queryFn: \(\{ signal \}\) => getDriverManifest\(/);
  assert.match(panel, /const taps = useRunTaps\(/);
  assert.match(panel, /kind: "arrive", fromIndex: run\.currentStopIndex/);
  // Only the tap list moves a trip on, and it says that riders stay on board.
  assert.doesNotMatch(panel, /next_stop/);
  assert.match(read("./run-taps.ts"), /action: "next_stop", expectedStopIndex: tap\.fromIndex, keepBoarded: true/);
});

test("wiring: 'Booked' counts the list of the trip on Home, and opens Details", () => {
  const panel = read(PANEL);
  assert.match(panel, /booked: peopleBooked\(taps\.run\?\.reservations\),/);
  assert.match(panel, /onPress: strip\.key === "next" \? openNext : \(\) => setDetails\(true\)/);
});

test("wiring: a refusal is a notice, never a pop-up", () => {
  const panel = read(PANEL);
  // The pop-ups that are left ask before something is ended for good.
  const popUps = [...panel.matchAll(/Alert\.alert\(\s*([^,]+),/g)].map((m) => m[1]);
  assert.deepEqual(popUps, ["question.title", "question.title"]);
  assert.doesNotMatch(panel, /Could not update run|Could not start run|Confirm arrival and alighting|Confirm no-show/);
  assert.match(panel, /setRefusal\(/);
});

test("wiring: the hop buttons know nothing of GPS, signal or requests under way", () => {
  const bottom = read(BAR);
  const hops = bottom.slice(bottom.indexOf("function HopButton"), bottom.indexOf("const styles"));
  assert.match(hops, /minHeight: 64|styles\.hop/);
  assert.match(bottom, /disabled=\{hops\.onDisabled\}/);
  assert.match(bottom, /disabled=\{hops\.offDisabled\}/);
  assert.doesNotMatch(bottom, /useIsOffline|isOnline|location|position/i);
  // A double tap on "Arrived at ASC · End trip" must not press "Next trip".
  assert.match(bottom, /const press = useTouchGuard\(shownKey\);/);
  for (const handler of bottom.match(/onPress=\{press\(|onPress=\{\(\) => on/g) ?? []) assert.match(handler, /press\(/);
  assert.match(read("../hooks/useTouchGuard.ts"), /if \(acceptsTouch\(shownAt\.current, performance\.now\(\)\)\) action\(\);/);
});

test("wiring: Undo takes back one tap for one press, and a swallowed press does not buzz", () => {
  const undoBar = read("../components/ejeep/UndoBar.tsx");
  // The tap before it is offered in the same place, and the bar moves when the buttons below it change.
  assert.match(undoBar, /useTouchGuard\(`\$\{shownKey\}\|\$\{undone\}`\)/);
  assert.match(undoBar, /onPress=\{press\(\(\) => \{\s*setUndone\(undone \+ 1\);\s*onUndo\(\);/);
  const bottom = read(BAR);
  assert.match(bottom, /<UndoBar shownKey=\{shownKey\}/);
  assert.match(read("../components/ejeep/BookedPassengerCard.tsx"), /<UndoBar shownKey=\{shownKey\}/);
  assert.match(read(PANEL), /shownKey=\{barKey\(runId, state, bar\)\}/);
  // The driver feels only what was counted.
  const button = bottom.slice(bottom.indexOf("function HopButton"), bottom.indexOf("const styles"));
  assert.doesNotMatch(button, /Haptics/);
  assert.match(bottom, /press\(\(\) => \{\s*void Haptics\.impactAsync\([^)]*\);\s*onHop\(kind\);/);
});

test("wiring: the cancel question is about the trip that is cancelled", () => {
  assert.match(read(PANEL), /const question = cancelTripQuestion\(run, today\);\s*Alert\.alert\(question\.title, question\.body,[\s\S]{0,200}act\("cancel"\)/);
});

test("wiring: 'End this trip' asks first, is not there on an old server, and one tap says who got off", () => {
  const panel = read(PANEL);
  assert.match(panel, /const question = endTripQuestion\(/);
  assert.match(panel, /Alert\.alert\(\s*question\.title,\s*question\.body,[\s\S]{0,260}act\("finish"\)/);
  assert.equal(panel.split('act("finish")').length, 2, "only from the question");
  assert.match(panel, /canEnd=\{status === "on_route" && !!rules\?\.canEndTrip\}/);
  assert.match(panel, /action === "cancel" \|\| action === "finish" \? \{ confirmAlighted: true \}/);
  const details = read("../components/ejeep/EjeepSheet.tsx");
  assert.match(details, /\{canEnd && \(\s*<Button\s*title="End this trip"/);
  assert.match(details, /off: "Got off"/);
  assert.match(panel, /kind === "off"[\s\S]{0,60}reservationId: booking\.id/);
  // DriverMapHome scrolls the sheet: only the sideways lists scroll in it.
  for (const list of details.match(/<ScrollView\s[\s\S]*?>/g) ?? []) assert.match(list, /horizontal/);
});

test("wiring: a finished trip stays on Home until the day after it, as long as the server shows it", () => {
  assert.match(
    read(PANEL),
    /const keptIsOld = !!read && read\.id === kept && isOver\(read\.status\) && read\.serviceDate < yesterday;\s*useEffect\(\(\) => \{\s*if \(keptIsOld\) setKept\(null\);\s*\}, \[keptIsOld\]\);/,
  );
});

test("wiring: recording walk-ins by seat is gone; '+ 1' is all it takes", () => {
  const panel = read(PANEL) + read("../components/ejeep/EjeepSheet.tsx");
  assert.doesNotMatch(panel, /useGetFixedLoopAvailability|useRecordFixedLoopWalkIn|FixedLoopPlacePicker|Record walk-ins/);
  assert.equal(existsSync(new URL("../components/FixedLoopPlacePicker.tsx", import.meta.url)), false);
});

test("wiring: a map home with its own place for the location chip", () => {
  const panel = read(PANEL);
  assert.match(panel, /<DriverMapHome\s+map=\{\(padding\) => \(\s*<LguRouteMap/);
  assert.match(panel, /<LocationSettingsChip \/>/);
  // DriverMapHome places SOS itself.
  assert.doesNotMatch(panel, /<SosButton/);
  const home = read("../app/(tabs)/index.tsx");
  const ejeep = home.slice(home.indexOf("function EjeepRunsContent"));
  assert.match(ejeep, /if \(state === "ready" && service\) return <FixedLoopOperatorPanel service=\{service\} \/>;/);
  assert.equal(ejeep.split("<FixedLoopOperatorPanel").length, 2, "not inside the chip's wrapper");
});
