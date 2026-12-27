import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { EtrikeWait } from "@workspace/api-client-react";
import {
  createWaitFailure,
  etrikeWaitView,
  moveWait,
  placeOfWait,
  placeText,
  samePlace,
  waitAnnouncement,
  waitBody,
  waitEndUnknown,
  waitEndsText,
  waitRequestId,
  waitsHere,
  type WaitPlace,
} from "./etrike-wait";

const NOW = Date.parse("2026-12-22T08:00:00Z");
const w = (o: Partial<EtrikeWait>): EtrikeWait => ({ id: 4, routeId: 1, stopId: 3, status: "waiting", createdAt: "2026-12-22T07:50:00Z", expiresAt: new Date(NOW + 12.5 * 60_000).toISOString(), endedAt: null, endedReason: null, ...o });
const names = (id: number) => (id === 3 ? "Plaza" : undefined);
const SEEN = "The driver can see you're waiting";
const stopAt = (stopId: number): WaitPlace => ({ kind: "stop", stopId });
const SPOT: WaitPlace = { kind: "spot", lat: 18.3, lon: 121.405, nextStopId: 12, label: "between Plaza and School" };
const spotWait = w({ stopId: 12, spot: { lat: 18.3, lon: 121.405, label: "Between Plaza and School" } });

test("waiting shows the stop, and on its own line when the wait ends", () => {
  assert.deepEqual(etrikeWaitView(w({}), 1, names, NOW), { state: "waiting", title: SEEN, text: "At Plaza", ends: "Your wait ends in 13 min", canStartWait: false, canCancel: true });
  // No news for long after its 20 minutes (no signal): it is over.
  const late = w({ expiresAt: new Date(NOW - 61_000).toISOString() });
  assert.equal(etrikeWaitView(late, 1, names, NOW).state, "expired");
  // The server just said that it is live: then the phone's clock is wrong, and it can still be cancelled.
  const fresh = etrikeWaitView(late, 1, names, NOW, { fresh: true });
  assert.deepEqual([fresh.state, fresh.canCancel, fresh.canStartWait], ["waiting", true, false]);
});

test("waitsHere: a wait that goes on, on this route, at a place it still has", () => {
  const stops = [{ id: 3 }, { id: 12 }];
  assert.equal(waitsHere(w({}), 1, stops, NOW, false), true);
  assert.equal(waitsHere(spotWait, 1, stops, NOW, false), true);
  // The server knows the spot, also when the stop after it is gone.
  assert.equal(waitsHere(spotWait, 1, [{ id: 3 }], NOW, false), true);
  assert.equal(waitsHere(w({}), 1, [{ id: 12 }], NOW, false), false);
  assert.equal(waitsHere(w({}), 2, stops, NOW, false), false);
  assert.equal(waitsHere(null, 1, stops, NOW, false), false);
  for (const status of ["served", "expired", "cancelled"] as const) assert.equal(waitsHere(w({ status }), 1, stops, NOW, true), false);
  // The same clock as the text: an answer from long ago is over, unless the server just gave it.
  const late = w({ expiresAt: new Date(NOW - 61_000).toISOString() });
  assert.equal(waitsHere(late, 1, stops, NOW, false), false);
  assert.equal(waitsHere(late, 1, stops, NOW, true), true);
});

test("the time is until the wait ends, and the last minutes are right too", () => {
  const ends = (seconds: number) => waitEndsText(w({ expiresAt: new Date(NOW + seconds * 1000).toISOString() }), NOW);
  assert.equal(ends(19 * 60 + 50), "Your wait ends in 20 min");
  assert.equal(ends(2 * 60), "Your wait ends in 2 min");
  assert.equal(ends(70), "Your wait ends in 1 min");
  assert.equal(ends(60), "Your wait ends in 1 min");
  assert.equal(ends(59), "Your wait ends in less than 1 min");
  assert.equal(ends(5), "Your wait ends in less than 1 min");
  // Its time is over, but the server has not said so yet.
  assert.equal(ends(-5), "Your wait ends in less than 1 min");
});

test("never more minutes than the wait is long, also when the phone's clock runs behind", () => {
  const started = (behindMs: number, minutes = 20) => {
    const createdAt = new Date(NOW + behindMs).toISOString();
    const expiresAt = new Date(NOW + behindMs + minutes * 60_000).toISOString();
    return waitEndsText({ createdAt, expiresAt }, NOW);
  };
  assert.equal(started(0), "Your wait ends in 20 min");
  assert.equal(started(3_000), "Your wait ends in 20 min");
  assert.equal(started(5 * 60_000), "Your wait ends in 20 min");
  // The length comes from the wait itself.
  assert.equal(started(3_000, 15), "Your wait ends in 15 min");
});

// Source check: the panel needs React Native, which node cannot load.
test("the bar shows when the wait ends on a line of its own, also when another place was tapped", () => {
  const panel = readFileSync(new URL("../components/EtrikeWaitPanel.tsx", import.meta.url), "utf8");
  assert.equal(panel.match(/<AppText[^>]*>\s*\{view\.ends\}\s*<\/AppText>/g)?.length, 2);
});

test("waiting at a stop with no known name says your stop", () => {
  assert.equal(etrikeWaitView(w({ stopId: 9 }), 1, names, NOW).text, "At your stop");
});

test("ended states", () => {
  for (const [status, text] of [["served", "An e-trike reached your stop"], ["expired", "Your wait ended after 20 minutes"], ["cancelled", "Wait cancelled"]] as const)
    assert.deepEqual(etrikeWaitView(w({ status }), 1, names, NOW), { state: status, title: null, text, canStartWait: true, canCancel: false });
  assert.deepEqual(etrikeWaitView(null, 1, names, NOW), { state: "none", title: null, text: null, canStartWait: true, canCancel: false });
});

test("waiting at a spot names the stops around it", () => {
  assert.equal(etrikeWaitView(spotWait, 1, names, NOW).text, "Between Plaza and School");
  assert.equal(etrikeWaitView({ ...spotWait, status: "served" }, 1, names, NOW).text, "An e-trike reached your spot");
});

test("no driver on the route: does not claim that one sees you", () => {
  assert.equal(etrikeWaitView(w({}), 1, names, NOW, { noDriver: true }).title, "You're waiting. A driver sees it when one comes online.");
  assert.equal(etrikeWaitView(w({}), 1, names, NOW, { noDriver: false }).title, SEEN);
});

test("a wait on another route", () => {
  assert.deepEqual(etrikeWaitView(w({ routeId: 2 }), 1, names, NOW), { state: "other_route", title: "You are waiting on another e-trike route.", text: null, canStartWait: false, canCancel: true });
  assert.equal(etrikeWaitView(w({ routeId: 2 }), 1, names, NOW, { routeName: "Pudtol loop" }).title, "You are waiting on Pudtol loop.");
  assert.equal(etrikeWaitView(w({ routeId: 2, status: "served" }), 1, names, NOW).state, "none");
});

test("waitRequestId reuses the id only for the same place", () => {
  let n = 0; const make = () => `id-${++n}`;
  const a = waitRequestId(null, 1, stopAt(3), make);
  assert.equal(a.id, "id-1");
  assert.equal(waitRequestId(a, 1, stopAt(3), make), a);
  assert.equal(waitRequestId(a, 1, stopAt(4), make).id, "id-2");
  const b = waitRequestId(a, 1, SPOT, make);
  assert.equal(b.id, "id-3");
  assert.equal(waitRequestId(b, 1, { ...SPOT }, make), b);
  // The dot was moved, or the other direction was chosen.
  assert.equal(waitRequestId(b, 1, { ...SPOT, lat: 18.3001 }, make).id, "id-4");
  assert.equal(waitRequestId(b, 1, { ...SPOT, nextStopId: 11 }, make).id, "id-5");
  assert.equal(waitRequestId(a, 2, stopAt(3), make).id, "id-6");
});

test("waitBody sends a spot or a stop, never both", () => {
  assert.deepEqual(waitBody(1, stopAt(3), "id-1"), { routeId: 1, stopId: 3, clientRequestId: "id-1" });
  assert.deepEqual(waitBody(1, SPOT, "id-1"), { routeId: 1, spot: { lat: 18.3, lon: 121.405, nextStopId: 12 }, clientRequestId: "id-1" });
});

test("the place of a wait, and the chosen place in words", () => {
  assert.deepEqual(placeOfWait(w({})), stopAt(3));
  assert.deepEqual(placeOfWait(spotWait), { ...SPOT, label: "Between Plaza and School" });
  assert.equal(samePlace(placeOfWait(spotWait), SPOT), true);
  assert.equal(samePlace(stopAt(12), SPOT), false);
  assert.equal(samePlace(stopAt(3), stopAt(3)), true);
  assert.equal(samePlace(null, stopAt(3)), false);
  // The server puts the spot on its own line, a few steps from the phone's.
  assert.equal(samePlace({ ...SPOT, lat: SPOT.lat + 0.00009 }, SPOT), true);
  assert.equal(samePlace({ ...SPOT, lat: SPOT.lat + 0.0003 }, SPOT), false);
  assert.equal(samePlace({ ...SPOT, nextStopId: 13 }, SPOT), false);
  assert.equal(placeText(stopAt(3), names), "At Plaza");
  assert.equal(placeText(SPOT, names), "Between Plaza and School");
});

test("moveWait: the old wait first; a failed new one never brings it back", async () => {
  const calls: string[] = [];
  const cancelled = w({ status: "cancelled" });
  const next = w({ id: 5 });
  const step = <T,>(name: string, value: T | Error) => async () => {
    calls.push(name);
    if (value instanceof Error) throw value;
    return value;
  };
  assert.deepEqual(await moveWait(step("cancel", cancelled), step("create", next)), { kind: "moved", wait: next });
  assert.deepEqual(calls, ["cancel", "create"]);
  const error = new Error("no");
  assert.deepEqual(await moveWait(step("cancel", cancelled), step("create", error)), { kind: "ended", old: cancelled, error });
  calls.length = 0;
  assert.deepEqual(await moveWait(step("cancel", error), step("create", next)), { kind: "kept", error });
  assert.deepEqual(calls, ["cancel"], "no second wait while the first may be live");
});

test("createWaitFailure", () => {
  const wait = w({});
  assert.deepEqual(createWaitFailure({ status: 409, data: { code: "ALREADY_WAITING", wait } }), { kind: "already_waiting", wait });
  assert.deepEqual(createWaitFailure({ status: 409, data: { code: "ACTIVE_TRIP" } }), { kind: "active_trip" });
  assert.deepEqual(createWaitFailure({ status: 500, data: { error: "Server down" } }), { kind: "error", message: "Server down" });
  assert.deepEqual(createWaitFailure({}), { kind: "error", message: "Could not save your wait. Try again." });
});

test("createWaitFailure: the answers about a spot", () => {
  const options = [{ nextStopId: 12, directionLabel: "towards Market" }, { nextStopId: 14, directionLabel: "towards Plaza" }];
  assert.deepEqual(createWaitFailure({ status: 409, data: { code: "DIRECTION_NEEDED", options } }), { kind: "direction", options });
  assert.equal(createWaitFailure({ status: 409, data: { code: "DIRECTION_NEEDED", options: [] } }).kind, "error");
  const nearest = { lat: 18.3, lon: 121.4, distanceM: 140 };
  assert.deepEqual(createWaitFailure({ status: 409, data: { code: "TOO_FAR_FROM_ROUTE", nearest } }), { kind: "too_far", nearest });
  assert.deepEqual(createWaitFailure({ status: 409, data: { code: "TOO_FAR_FROM_ROUTE", error: "Too far." } }), { kind: "error", message: "Too far." });
  assert.deepEqual(createWaitFailure({ status: 409, data: { code: "NO_ROAD_LINE" } }), { kind: "no_road_line" });
  assert.deepEqual(createWaitFailure({ status: 404, data: { code: "STOP_NOT_FOUND" } }), { kind: "stop_gone" });
});

test("waitAnnouncement only on the same wait leaving waiting", () => {
  assert.equal(waitAnnouncement(w({}), w({ status: "served" })), "An e-trike reached your stop");
  assert.equal(waitAnnouncement(w({}), w({ status: "expired" })), "Your wait ended after 20 minutes");
  assert.equal(waitAnnouncement(spotWait, { ...spotWait, status: "served" }), "An e-trike reached your spot");
  assert.equal(waitAnnouncement(w({}), null), null);
  assert.equal(waitAnnouncement(null, w({})), null);
  assert.equal(waitAnnouncement(w({}), w({ id: 5, status: "served" })), null);
});

// Two minutes after a wait ended the server gives none any more, and a phone can sleep longer.
test("a live wait that is just gone has ended; it is said until the next wait", () => {
  const later = NOW + 25 * 60_000;
  /** What came to the page, one after the other: an answer, or only a later time. */
  const unknown = (...steps: [wait: EtrikeWait | null, nowMs: number, fresh: boolean][]) =>
    steps.reduce((was, [wait, nowMs, fresh]) => waitEndUnknown(was, wait, nowMs, fresh), false);
  // On waking the clock says first that it is over.
  assert.equal(unknown([w({}), NOW, true], [w({}), later, false], [null, later, true]), true);
  // Its time is not over yet: a c-trike booking or the office may have ended it.
  assert.equal(unknown([w({}), NOW, true], [null, NOW, true]), true);
  // The server just gave it, so the phone's clock is wrong.
  assert.equal(unknown([w({}), later, true], [null, later, true]), true);
  // An answer said how it ended, also after a cancel or a move on this page.
  for (const status of ["served", "expired", "cancelled"] as const) {
    assert.equal(unknown([w({}), NOW, true], [w({ status }), NOW, true], [null, later, true]), false, status);
  }
  // Kept on the phone from hours ago: this page never showed it as live.
  assert.equal(unknown([w({}), later, false], [null, later, true]), false);
  assert.equal(unknown([null, NOW, true]), false);

  const none = { state: "none", title: null, canStartWait: true, canCancel: false };
  assert.deepEqual(etrikeWaitView(null, 1, names, NOW, { gone: true }), { ...none, text: "Your wait has ended" });
  assert.deepEqual(etrikeWaitView(null, 1, names, NOW), { ...none, text: null });
});

// Final review fix (Task 4 minors): a 409 ALREADY_WAITING without the wait
// is an ordinary error, and a cancel (by the passenger or a c-trike booking)
// is never announced as an arrival.
test("createWaitFailure: 409 ALREADY_WAITING without a wait is an error", () => {
  assert.equal(createWaitFailure({ status: 409, data: { code: "ALREADY_WAITING" } }).kind, "error");
  assert.equal(createWaitFailure({ status: 409, data: { code: "ALREADY_WAITING", wait: null } }).kind, "error");
});

test("waitAnnouncement: waiting to cancelled announces nothing", () => {
  assert.equal(waitAnnouncement(w({}), w({ status: "cancelled" })), null);
});
