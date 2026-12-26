import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { FixedLoopReservation, FixedLoopRun, FixedLoopService, MapRoutesResponse } from "@workspace/api-client-react";
import {
  didNotLeave,
  didNotLeaveText,
  dropoffText,
  placesText,
  sharingWindow,
  ticketEndText,
  ticketLive,
  ticketNotice,
  ticketPill,
  ticketPoints,
  ticketTrack,
  tripStopPins,
  type TrackInput,
} from "./ejeep-ticket";
import type { RouteLine } from "./route-point";

const NOW = Date.parse("2026-12-24T09:00:00.000Z"); // 5:00 PM in Manila
const minutes = (n: number) => new Date(NOW + n * 60_000).toISOString();

const STOPS = ["Pudtol Market", "Payanan Road", "Dagupan Gym", "Luna NHS", "ASC"].map((name, i) => ({
  key: `s${i}`,
  name,
  lat: 18.2,
  lon: 121.3 + i / 100,
}));

const run = (over: Partial<FixedLoopRun> = {}): FixedLoopRun => ({
  id: 40,
  serviceDate: "2026-12-24",
  direction: "to_asc",
  unitLabel: "Unit 1",
  departureAt: minutes(30),
  arrivalAt: minutes(75),
  stops: STOPS,
  status: "scheduled",
  currentStopIndex: 0,
  bookingOpen: true,
  pickupOpen: true,
  hasRoadLine: true,
  ...over,
});
const running = (currentStopIndex: number, over: Partial<FixedLoopRun> = {}) =>
  run({ status: "on_route", departureAt: minutes(-20), bookingOpen: false, currentStopIndex, ...over });

const stopPlace = (index: number) => ({
  kind: "stop" as const,
  lat: STOPS[index]!.lat,
  lon: STOPS[index]!.lon,
  label: STOPS[index]!.name,
  segment: index,
});
/** On the road after stop `segment`, `part` of the way to the next one. */
const spotPlace = (segment: number, part = 0.5) => ({
  kind: "spot" as const,
  lat: 18.2,
  lon: 121.3 + (segment + part) / 100,
  label: `Between ${STOPS[segment]!.name} and ${STOPS[segment + 1]!.name}`,
  segment,
});
const TELL = { kind: "tell_driver" as const, lat: null, lon: null, label: "Anywhere (passenger tells the driver)", segment: null };

const ticket = (over: Partial<FixedLoopReservation> = {}): FixedLoopReservation => ({
  id: 7,
  reference: "PL-000007",
  run: run(),
  pickupIndex: 3,
  dropoffIndex: 4,
  pickupName: "Luna NHS",
  dropoffName: "ASC",
  seats: [4],
  standing: [],
  status: "confirmed",
  source: "app",
  createdAt: minutes(-60),
  pickup: stopPlace(3),
  dropoff: stopPlace(4),
  canCancel: true,
  ...over,
} as FixedLoopReservation);

const service = (activeRun: FixedLoopRun | null, at: number | null = 1.5, updatedAt = minutes(0)): FixedLoopService => ({
  id: 1,
  name: "Loop",
  vehicleId: 1,
  unitLabel: "Unit 1",
  seatedCapacity: 19,
  standingCapacity: 10,
  bookingDays: 7,
  outboundStops: STOPS,
  returnStops: [...STOPS].reverse(),
  vehicleStatus: activeRun ? "on_route" : "scheduled",
  location: at === null ? null : { lat: 18.2, lon: 121.3 + at / 100, updatedAt },
  activeRun,
});

const STOP_M = 1056;
const LINE: RouteLine = {
  coords: [{ lat: 18.2, lon: 121.3 }, { lat: 18.2, lon: 121.34 }],
  closed: false,
  lengthM: 4 * STOP_M,
  stops: STOPS.map((s, i) => ({ id: s.key, alongM: i * STOP_M, pinned: true })),
};

const track = (over: Partial<TrackInput> = {}) =>
  ticketTrack({ ticket: ticket(), ticketKnown: true, service: service(null), answer: "known", line: null, nowMs: NOW, ...over });
/** The words while this passenger's own trip is the one on the road. */
const onRoad = (at: number, over: Partial<FixedLoopReservation> = {}, more: Partial<TrackInput> = {}) =>
  track({ ticket: ticket({ run: running(at), ...over }), service: service(running(at)), ...more });

describe("the e-jeep on the ticket's map", () => {
  it("shows the e-jeep only on this ticket's own trip", () => {
    const other = track({ service: service(run({ id: 39, status: "on_route" })) });
    assert.equal(other.vehicle, null);
    assert.equal(other.title, "Your e-jeep leaves at 5:30 PM.");
    assert.equal(other.detail, "It will show here when the trip starts.");
    // Parked between trips: its place is not this passenger's trip either.
    assert.equal(track().vehicle, null);
    const mine = onRoad(1);
    assert.equal(mine.vehicle?.kind, "ejeep");
    assert.equal(mine.vehicle?.old, false);
  });

  it("another day names the day; a late start does not promise a time that is over", () => {
    const tomorrow = ticket({ run: run({ departureAt: "2026-12-24T21:30:00.000Z" }) });
    assert.equal(track({ ticket: tomorrow }).title, "Your e-jeep leaves on Fri, Dec 25 at 5:30 AM.");
    const late = track({ ticket: ticket({ run: run({ departureAt: minutes(-5) }) }) });
    assert.equal(late.title, "Your e-jeep was planned for 4:55 PM.");
    assert.equal(late.detail, "It has not started yet. It will show here when the trip starts.");
  });

  it("more than 20 minutes late and not started: it did not leave on time and may not come", () => {
    // As the server says it: no more bookings, 20 minutes after its time.
    const at = (min: number, over: Partial<FixedLoopReservation> = {}) =>
      ticket({ run: run({ departureAt: minutes(min), pickupOpen: min >= -20 }), ...over });
    for (const known of [true, false]) {
      assert.equal(didNotLeave(at(-20), known, NOW), false);
      assert.equal(didNotLeave(at(-20 - 1 / 60), known, NOW), true);
      assert.equal(didNotLeave(at(-40, { status: "boarded" }), known, NOW), false);
      assert.equal(didNotLeave(at(-40, { status: "cancelled" }), known, NOW), false);
      assert.equal(didNotLeave(ticket({ run: run({ status: "boarding", departureAt: minutes(-40) }) }), known, NOW), false);
    }

    assert.equal(track({ ticket: at(-20) }).title, "Your e-jeep was planned for 4:40 PM.");
    const late = track({ ticket: at(-25) });
    assert.deepEqual([late.title, late.detail, late.vehicle], ["The 4:35 PM e-jeep did not leave on time.", "It may not come.", null]);
    assert.deepEqual(didNotLeaveText(at(-25).run, NOW), { title: late.title, detail: late.detail });
    const yesterday = ticket({ run: run({ departureAt: "2026-12-23T08:55:00.000Z", pickupOpen: false }) });
    assert.equal(track({ ticket: yesterday }).title, "The e-jeep of Wed, Dec 23 at 4:55 PM did not leave on time.");
    // It started after all.
    assert.equal(onRoad(1).vehicle?.kind, "ejeep");
  });

  it("a wrong clock on the phone changes nothing: with an answer of now the server says whether it left", () => {
    // 40 minutes ahead: the 5:15 PM e-jeep is not due yet.
    const due = ticket({ run: run({ departureAt: minutes(-25), pickupOpen: true }) });
    assert.equal(didNotLeave(due, true, NOW), false);
    assert.equal(track({ ticket: due }).title, "Your e-jeep was planned for 4:35 PM.");
    assert.equal(ticketNotice(due, true, NOW).tone, "info");
    // 40 minutes behind.
    const gone = ticket({ run: run({ departureAt: minutes(15), pickupOpen: false }) });
    assert.equal(didNotLeave(gone, true, NOW), true);
    assert.equal(track({ ticket: gone }).detail, "It may not come.");
    // A ticket saved before it left keeps "open" for ever: then only the clock can tell.
    assert.equal(didNotLeave(due, false, NOW), true);
    assert.equal(didNotLeave(gone, false, NOW), false);
    // An old server does not say it.
    assert.equal(didNotLeave(ticket({ run: run({ departureAt: minutes(-25), pickupOpen: undefined }) }), true, NOW), true);
  });

  it("the same without an answer of now: the plan, and no promise that it comes", () => {
    const late = ticket({ run: run({ departureAt: minutes(-25) }) });
    const words = (answer: TrackInput["answer"]) => track({ ticket: late, answer });
    for (const answer of ["offline", "failed", "loading"] as const) {
      assert.equal(words(answer).title, "Your e-jeep was planned for 4:35 PM.", answer);
    }
    assert.equal(words("offline").detail, "No signal.");
    assert.equal(words("failed").detail, "Can't update where the e-jeep is right now.");
    assert.equal(words("loading").detail, "Looking for your e-jeep…");
  });

  it("an old ticket with a new answer about the e-jeeps: it may have left, so nothing is claimed", () => {
    const at = (min: number, answer: TrackInput["answer"] = "known") =>
      track({ ticket: ticket({ run: run({ departureAt: minutes(min) }) }), ticketKnown: false, answer });
    assert.deepEqual([at(-25).title, at(-25).detail], ["Your e-jeep was planned for 4:35 PM.", "Looking for your e-jeep…"]);
    assert.deepEqual([at(-10).title, at(-10).detail], ["Your e-jeep was planned for 4:50 PM.", "It will show here when the trip starts."]);
    assert.equal(at(-25, "offline").detail, "No signal.");
    assert.equal(at(-25, "failed").detail, "Can't update where the e-jeep is right now.");
    // The e-jeep that is on this trip still shows.
    assert.equal(track({ ticketKnown: false, service: service(run({ status: "on_route", currentStopIndex: 1 })) }).vehicle?.kind, "ejeep");
    assert.match(
      read("../app/reservation/[id]/track.tsx"),
      /ticketKnown: positionKnown\(\{ offline, isError: query\.isError, dataUpdatedAt: query\.dataUpdatedAt \}, nowMs\),/,
    );
  });

  it("on the road from the first stop means it left there", () => {
    const first = { pickup: stopPlace(0), pickupIndex: 0, pickupName: "Pudtol Market" };
    const at = (place: number | null, line: RouteLine | null = LINE) =>
      onRoad(0, first, { service: service(running(0), place), line }).title;
    assert.equal(at(0.5), "The e-jeep has left Pudtol Market, where you get on.");
    assert.equal(at(null), "The e-jeep has left Pudtol Market, where you get on.");
    assert.equal(at(0.5, null), "The e-jeep has left Pudtol Market, where you get on.");
    // A spot a little further is still ahead of it.
    assert.equal(onRoad(0, { pickup: spotPlace(0), pickupIndex: 0 }).title, "Now at Pudtol Market · you are next");
  });

  it("says where it is and how many stops before you", () => {
    assert.equal(onRoad(1).title, "Now at Payanan Road · 2 stops before you");
    assert.equal(onRoad(2).title, "Now at Dagupan Gym · your stop is next");
    assert.equal(onRoad(3).title, "The e-jeep is at your stop.");
    assert.equal(onRoad(4).title, "Now at ASC · it has passed where you get on");
    const boarding = run({ status: "boarding" });
    const atStart = track({ ticket: ticket({ run: boarding }), service: service(boarding, 0) });
    assert.equal(atStart.title, "Boarding at Pudtol Market");
    assert.equal(atStart.detail, "Leaves at 5:30 PM.");
    assert.ok(atStart.vehicle);
  });

  it("a spot on the road is after its stop, so that stop comes first", () => {
    const spot = { pickup: spotPlace(2), pickupIndex: 2 };
    assert.equal(onRoad(0, spot).title, "Now at Pudtol Market · 2 stops before you");
    assert.equal(onRoad(1, spot).title, "Now at Payanan Road · 1 stop before you");
    assert.equal(onRoad(2, spot).title, "Now at Dagupan Gym · you are next");
    assert.equal(onRoad(3, spot).title, "Now at Luna NHS · it has passed where you get on");
  });

  it("the e-jeep is already past the spot before the driver taps the next stop", () => {
    const spot = { pickup: spotPlace(2, 0.3), pickupIndex: 2 };
    const at = (place: number, line: RouteLine | null = LINE, updatedAt = minutes(0)) =>
      onRoad(2, spot, { service: service(running(2), place, updatedAt), line }).title;
    assert.equal(at(2.1), "Now at Dagupan Gym · you are next");
    assert.equal(at(2.35), "Now at Dagupan Gym · you are next");
    assert.equal(at(2.8), "Now at Dagupan Gym · it has passed where you get on");
    // An old position, or no road to measure on: only the driver's stop counts.
    assert.equal(at(2.8, LINE, minutes(-2)), "Now at Dagupan Gym · you are next");
    assert.equal(at(2.8, null), "Now at Dagupan Gym · you are next");
    // The same for a stop that it left.
    const left = (place: number) => onRoad(3, {}, { service: service(running(3), place), line: LINE }).title;
    assert.equal(left(3.02), "The e-jeep is at your stop.");
    assert.equal(left(3.4), "Now at Luna NHS · it has passed where you get on");
  });

  it("on board it counts to where you get off", () => {
    const aboard = { status: "boarded" as const, pickup: stopPlace(0), pickupIndex: 0 };
    assert.equal(onRoad(1, aboard).title, "Now at Payanan Road · 3 stops before you get off");
    assert.equal(onRoad(1, aboard).detail, "You are on board.");
    assert.equal(onRoad(3, aboard).title, "Now at Luna NHS · you get off next");
    assert.equal(onRoad(1, { ...aboard, dropoff: spotPlace(1) }).title, "Now at Payanan Road · you get off next");
    assert.equal(onRoad(2, { ...aboard, dropoff: TELL }).title, "Now at Dagupan Gym");
    assert.equal(onRoad(2, { ...aboard, dropoff: TELL }).detail, "You are on board. Tell the driver where to stop.");
    assert.equal(onRoad(3, { ...aboard, dropoff: stopPlace(3), dropoffIndex: 3 }).title, "Now at Luna NHS · you get off here");
  });

  it("an old server names only the stop numbers", () => {
    const old = { pickup: undefined, dropoff: undefined, canCancel: undefined, pickupIndex: 3, dropoffIndex: 4 };
    assert.equal(onRoad(1, old).title, "Now at Payanan Road · 2 stops before you");
  });

  it("the newest trip wins over the older ticket", () => {
    const view = track({ ticket: ticket({ run: running(0) }), service: service(running(2)) });
    assert.equal(view.title, "Now at Dagupan Gym · your stop is next");
  });

  it("an old position is grey with its time; none is said", () => {
    const old = onRoad(1, {}, { service: service(running(1), 1.5, minutes(-2)) });
    assert.equal(old.vehicle?.old, true);
    assert.deepEqual([old.seen, old.detail], ["Last seen at 4:58 PM.", null]);
    const none = onRoad(1, {}, { service: service(running(1), null) });
    assert.equal(none.vehicle, null);
    assert.equal(none.detail, "Waiting for the e-jeep's position.");
  });

  it("without a new answer nothing old is shown as now", () => {
    for (const answer of ["loading", "offline", "failed"] as const) {
      const view = onRoad(1, {}, { answer });
      assert.equal(view.vehicle, null, answer);
      assert.doesNotMatch(view.title, /Now at/, answer);
    }
    assert.equal(onRoad(1, {}, { answer: "offline" }).title, "No signal");
    assert.equal(onRoad(1, {}, { answer: "offline" }).detail, "The e-jeep will show here when it's back.");
    assert.equal(onRoad(1, {}, { answer: "loading" }).title, "Looking for your e-jeep…");
    assert.equal(onRoad(1, {}, { answer: "failed" }).title, "Can't update where the e-jeep is right now.");
    // The timetable is still true.
    assert.equal(track({ answer: "offline" }).title, "Your e-jeep leaves at 5:30 PM.");
    assert.equal(track({ answer: "offline" }).detail, "No signal. The e-jeep will show here when it's back.");
  });

  it("the trip ended on the road, but the ticket does not say so yet", () => {
    const view = track({ ticket: ticket({ run: running(3) }), service: service(null) });
    assert.equal(view.vehicle, null);
    assert.equal(view.title, "The e-jeep is not on this trip now.");
  });

  it("a ticket that is over shows no e-jeep", () => {
    for (const status of ["cancelled", "completed", "no_show"] as const) {
      const over = onRoad(1, { status });
      assert.equal(over.vehicle, null, status);
      assert.equal(over.title, ticketEndText(ticket({ status })), status);
    }
  });
});

describe("how a ticket ended", () => {
  it("nobody marked: neutral words, never no-show", () => {
    const ended = ticket({ status: "no_show", noShowSource: "run_end", run: run({ status: "completed" }) });
    assert.equal(ticketEndText(ended), "The trip ended before the driver marked you on board.");
    assert.deepEqual(ticketPill(ended), { label: "Trip ended", tone: "neutral" });
    const marked = ticket({ status: "no_show", noShowSource: "driver" });
    assert.equal(ticketEndText(marked), "The driver marked you as not there.");
    assert.deepEqual(ticketPill(marked), {});
    // An old server does not say who did it.
    assert.deepEqual(ticketPill(ticket({ status: "no_show", noShowSource: undefined })), {});
    assert.equal(ticketEndText(ticket({ status: "no_show", noShowSource: undefined })), "You were not marked on board.");
    assert.equal(ticketEndText(ticket()), null);
  });

  it("says who cancelled: the trip was cancelled, or the passenger gave up the place", () => {
    const tripCancelled = { status: "cancelled", run: run({ status: "cancelled" }) } as const;
    // The driver's cancel ends the reservation too, without a reason.
    for (const cancelReasonCode of [null, undefined]) {
      assert.equal(ticketEndText(ticket({ ...tripCancelled, cancelReasonCode })), "This trip was cancelled.");
    }
    // Their own cancel, also when the driver cancelled the trip later.
    assert.equal(ticketEndText(ticket({ ...tripCancelled, cancelReasonCode: "changed_mind" })), "This reservation was cancelled.");
    for (const cancelReasonCode of [null, "changed_mind"] as const) {
      assert.equal(ticketEndText(ticket({ status: "cancelled", cancelReasonCode })), "This reservation was cancelled.");
    }
  });

  it("only a ticket for a trip that can still come is tracked", () => {
    assert.equal(ticketLive(ticket()), true);
    assert.equal(ticketLive(ticket({ status: "boarded", run: running(1) })), true);
    assert.equal(ticketLive(ticket({ status: "cancelled" })), false);
    assert.equal(ticketLive(ticket({ run: run({ status: "cancelled" }) })), false);
    assert.equal(ticketEndText(ticket({ run: run({ status: "cancelled" }) })), "This trip was cancelled.");
  });
});

describe("sharing where you are", () => {
  it("opens one hour before departure, as on the server", () => {
    const at = (minutesBefore: number, over: Partial<FixedLoopReservation> = {}) =>
      sharingWindow(ticket({ run: run({ departureAt: minutes(minutesBefore), arrivalAt: minutes(minutesBefore + 45) }), ...over }), NOW);
    assert.deepEqual(at(90), { state: "early", text: "You can share your location from 5:30 PM." });
    assert.deepEqual(at(60), { state: "open" });
    assert.deepEqual(at(-20), { state: "open" });
    assert.deepEqual(at(24 * 60), { state: "early", text: "You can share your location on Fri, Dec 25 from 4:00 PM." });
    // One hour after the planned arrival it is over.
    assert.deepEqual(at(-105), { state: "open" });
    assert.deepEqual(at(-106), { state: "off" });
    assert.deepEqual(at(30, { status: "boarded" }), { state: "off" });
    assert.deepEqual(sharingWindow(ticket({ run: run({ status: "completed" }) }), NOW), { state: "off" });
  });
});

describe("what the ticket says", () => {
  it("the places", () => {
    assert.equal(placesText({ seats: [4], standing: [] }), "Seat 04");
    assert.equal(placesText({ seats: [4, 12], standing: [] }), "Seats 04, 12");
    assert.equal(placesText({ seats: [], standing: [3] }), "Standing S3");
    assert.equal(placesText({ seats: [4], standing: [1, 2] }), "Seat 04 · Standing S1, S2");
    assert.equal(placesText({ seats: [], standing: [] }), "None");
  });

  it("where to get off", () => {
    assert.equal(dropoffText(ticket()), "ASC");
    assert.equal(dropoffText(ticket({ dropoff: TELL, dropoffName: TELL.label })), "Tell the driver where to stop");
    assert.equal(dropoffText(ticket({ dropoff: undefined })), "ASC");
  });
});

describe("the pins", () => {
  it("get on and get off, by point or by stop", () => {
    assert.deepEqual(
      ticketPoints(ticket({ pickup: spotPlace(2) })).map((p) => [p.id, p.latitude, p.longitude]),
      [["board", 18.2, 121.3 + 2.5 / 100], ["alight", 18.2, 121.34]],
    );
    assert.deepEqual(ticketPoints(ticket({ dropoff: TELL })).map((p) => p.id), ["board"]);
    // An old server gives only stop numbers.
    const old = ticketPoints(ticket({ pickup: undefined, dropoff: undefined }));
    assert.deepEqual(old.map((p) => [p.id, p.longitude]), [["board", 121.3 + 3 / 100], ["alight", 121.34]]);
    // A stop without a map pin has no place to draw.
    const unpinned = STOPS.map((s) => ({ ...s, lat: null, lon: null }));
    assert.deepEqual(ticketPoints(ticket({ run: run({ stops: unpinned }), pickup: undefined, dropoff: undefined })), []);
  });

  it("the trip's own stops, with the place from the map when the trip has none", () => {
    const names = STOPS.map(({ key, name }) => ({ key, name }));
    const routes = {
      ejeep: { directions: [{ direction: "to_asc", stops: [{ ...STOPS[1], lat: 18.21 }, { ...STOPS[2], lat: null, lon: null }] }] },
    } as unknown as MapRoutesResponse;
    const pins = tripStopPins(run({ stops: names }), routes);
    assert.deepEqual(pins.map((p) => [p.id, p.number, p.latitude, p.line]), [["s1", 2, 18.21, "ejeep"]]);
    assert.equal(tripStopPins(run(), undefined).length, 5);
  });
});

// Source checks: these screens need React Native, which node cannot load.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");

describe("the ticket screens", () => {
  const screen = read("../app/reservation/[id].tsx");

  it("a trip that did not leave: the ticket says so, only with an answer of now, and stays open", () => {
    const show = "Show this reference to the driver. The time is when the e-jeep leaves Pudtol Market.";
    const near = `${show} Track it to see when it is near you.`;
    const late = ticket({ run: run({ departureAt: minutes(-25), pickupOpen: false }) });
    assert.deepEqual(ticketNotice(ticket(), true, NOW), { tone: "info", text: near });
    assert.deepEqual(ticketNotice(ticket(), false, NOW), { tone: "info", text: near });
    assert.deepEqual(ticketNotice(late, true, NOW), {
      tone: "warning",
      text: "The 4:35 PM e-jeep did not leave on time. It may not come. If it does, show this reference to the driver.",
    });
    assert.deepEqual(ticketNotice(late, false, NOW), { tone: "info", text: show });
    assert.equal(ticketLive(late), true);
    assert.match(
      screen,
      /ticketNotice\(\s*ticket,\s*positionKnown\(\{ offline, isError: query\.isError, dataUpdatedAt: query\.dataUpdatedAt \}, nowMs\),\s*nowMs,?\s*\)/,
    );
  });

  it("on board: where they get off, and no word any more about the reference or the map", () => {
    const text = (over: Partial<FixedLoopReservation> = {}, known = true) => {
      const notice = ticketNotice(ticket({ status: "boarded", run: running(1), ...over }), known, NOW);
      assert.equal(notice.tone, "info");
      return notice.text;
    };
    assert.equal(text(), "You are on board. You get off at ASC.");
    assert.equal(text({}, false), "You are on board. You get off at ASC.");
    assert.equal(text({ dropoff: TELL, dropoffName: TELL.label }), "You are on board. Tell the driver where to stop.");
    const spot = spotPlace(2);
    assert.equal(text({ dropoff: spot, dropoffName: spot.label }), "You are on board. You get off between Dagupan Gym and Luna NHS.");
    // An old server sends only the name of the stop.
    assert.equal(text({ dropoff: undefined }), "You are on board. You get off at ASC.");
    // They got on before its time, or the driver did not start the trip.
    const late = run({ departureAt: minutes(-25), pickupOpen: false });
    assert.equal(text({ run: late }), "You are on board. You get off at ASC.");
  });

  it("cancel: until on board, and only a ticket fetched now", () => {
    assert.match(screen, /ticketCancellable\(ticket\) && \(/);
    assert.match(screen, /disabled=\{!sessionTicket \|\| !ticketCancellable\(sessionTicket\)\}/);
    assert.match(screen, /You can cancel until you are on board\./);
    assert.doesNotMatch(screen, /run\.bookingOpen/);
  });

  it("sharing is off, with its time, until the server takes it", () => {
    assert.match(screen, /<PassengerLocationSharing reservationId=\{id\} notYet=\{sharing\.state === "early" \? sharing\.text : null\} \/>/);
    const card = read("../components/PassengerLocationSharing.tsx");
    assert.match(card, /disabled=\{!sharing && notYet !== null\}/);
    assert.match(card, /\{notYet\}<\/AppText>/);
  });

  it("the ticket and the list use the neutral words", () => {
    assert.match(screen, /<StatusPill status=\{ticket\.status\} \{\.\.\.ticketPill\(ticket\)\} \/>/);
    assert.match(read("../app/reservations.tsx"), /<StatusPill status=\{ticket\.status\} \{\.\.\.ticketPill\(ticket\)\} \/>/);
  });

  it("a weak signal does not hide the ticket that is already there", () => {
    // The ticket comes before the question whether the last try failed.
    assert.match(screen, /\{ticket \? \(\s*<>/);
    assert.doesNotMatch(screen, /query\.isError \|\| !ticket/);
    assert.match(screen, /query\.isError && [\s\S]{0,200}Can't update right now\. \$\{updatedText\(query\.dataUpdatedAt, nowMs\)\}/);
  });

  it("without signal and nothing saved, no list says that there are no rides", () => {
    for (const path of ["../app/reservations.tsx", "../app/history.tsx"]) {
      const list = read(path);
      const empty = list.search(/<EmptyState/);
      const failed = list.search(/!(?:query\.)?data \? \(\s*<ErrorState/);
      assert.ok(failed > 0 && failed < empty, path);
    }
    // A list that is there stays, and says when it is not of now.
    assert.match(read("../app/reservations.tsx"), /query\.data && query\.isError && !offline && [\s\S]{0,120}updatedText\(query\.dataUpdatedAt, Date\.now\(\)\)/);
  });

  it("the sharing card uses plain words", () => {
    const card = read("../components/PassengerLocationSharing.tsx");
    assert.doesNotMatch(card, /GPS fix|expire automatically|interrupted|assigned|live pickup location/);
  });

  it("its map: no signal is not a loading that never ends, and no request can hang", () => {
    const map = read("../app/reservation/[id]/track.tsx");
    // Without signal the question waits: that is not `isError`, but not loading either.
    assert.match(map, /valid && query\.isLoading \? \(\s*<LoadingState/);
    assert.equal(map.match(/queryFn: \(\{ signal \}\) => limited\(/g)?.length, 2);
    // A tap on "show the e-jeep and me" gives the map back once, not for good.
    assert.match(map, /polite: true,/);
    assert.match(
      read("../components/map/AppMap.tsx"),
      /\} else \{\n[^\n]*\n\s*focusMemory\.current = \{ \.\.\.focusMemory\.current, touched: false \};\n\s*\}\n\s*onRecenter\?\.\(\);/,
    );
  });

  it("its map draws the e-jeep's road and only what the rules allow", () => {
    const map = read("../app/reservation/[id]/track.tsx");
    assert.match(map, /<AppMap\b/);
    assert.match(map, /kind: "ejeep"/);
    assert.match(map, /assignedVehicle=\{view\.vehicle\}/);
    assert.doesNotMatch(map, /\bvehicles=/);
    assert.match(map, /insets=\{\{[^}]*bottom: sheetHeight/);
    assert.match(read("../app/_layout.tsx"), /name="reservation\/\[id\]\/track"/);
  });
});
