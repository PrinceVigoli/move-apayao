import { test } from "node:test";
import assert from "node:assert/strict";
import type { FixedLoopRunLoad } from "@workspace/api-client-react";
import { manifestLoad } from "./old-server";
import * as t from "./run-taps-core";

const T0 = 1_800_000_000_000;
const NONE: ReadonlySet<string> = new Set();
const never = () => false;

let made = 0;
type Extra = { runId?: number; at?: number; tapId?: string };
const base = ({ runId = 7, at = T0, tapId = `tap-${++made}` }: Extra) => ({ tapId, runId, at });
const on = (x: Extra = {}): t.RunTap => ({ ...base(x), kind: "on" });
const off = (x: Extra & { reservationId?: number } = {}): t.RunTap => ({
  ...base(x), kind: "off", ...(x.reservationId ? { reservationId: x.reservationId } : {}),
});
const board = (reservationId: number, x: Extra & { places?: number } = {}): t.RunTap => ({
  ...base(x), kind: "board", reservationId, name: "Ana", places: x.places ?? 1,
});
const noShow = (reservationId: number, x: Extra = {}): t.RunTap => ({
  ...base(x), kind: "no_show", reservationId, name: "Ana", places: 1,
});
const arrive = (fromIndex: number, x: Extra = {}): t.RunTap => ({ ...base(x), kind: "arrive", fromIndex, toName: "Payanan" });
const store = (...taps: t.RunTap[]): t.TapStore => ({ ...t.emptyTapStore("d1"), taps });
const add = (s: t.TapStore, ...taps: t.RunTap[]) => taps.reduce((acc, tap) => t.addTap(acc, tap, NONE), s);

type Ticket = t.ManifestLike["reservations"][number];
const ticket = (id: number, over: Partial<Ticket> = {}): Ticket => ({
  id, status: "confirmed", seats: [id], standing: [], pickupIndex: 0, dropoffIndex: 4, ...over,
});
const load = (over: Partial<FixedLoopRunLoad> = {}): FixedLoopRunLoad => ({
  onBoard: 0, seated: 0, standing: 0, booked: 0, capacity: 29, placesFree: 29, full: false, carried: 0, ...over,
});
/** Five stops, so the last one is index 4. */
const trip = (
  reservations: Ticket[] = [],
  over: { at?: number; status?: t.ManifestLike["run"]["status"]; load?: FixedLoopRunLoad } = {},
): t.ManifestLike => ({
  run: { currentStopIndex: over.at ?? 0, status: over.status ?? "on_route", stops: [0, 1, 2, 3, 4].map((i) => ({ name: `S${i}` })) as never },
  reservations,
  ...(over.load ? { load: over.load } : {}),
});
/** As an updated server sends it: its own count beside the list. */
const updated = (m: t.ManifestLike): t.ManifestLike => ({ ...m, load: manifestLoad(m) });

/** As the API client throws it. */
const answer = (status: number, data: unknown = { error: "No" }, headers: Record<string, string> = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { status, data, headers: new Headers(headers) });

// --- The list ----------------------------------------------------------------------------

test("a double tap counts once; two people one after the other count twice", () => {
  const s = add(store(), on({ at: T0 }), on({ at: T0 + t.BOUNCE_MS - 1 }), on({ at: T0 + 700 }));
  assert.deepEqual(s.taps.map((x) => x.at), [T0, T0 + 700]);
  // Another button, or another trip, is not a double tap.
  assert.equal(add(store(), on(), off({ at: T0 + 50 }), on({ at: T0 + 60, runId: 8 })).taps.length, 3);
  // "Got off" for two different people in the list.
  assert.equal(add(store(), off({ reservationId: 1 }), off({ reservationId: 2, at: T0 + 50 })).taps.length, 2);
  const before = add(store(), on());
  assert.equal(t.addTap(before, on({ at: T0 + 10 }), NONE), before, "nothing changed, so nothing is saved again");
});

test("a second 'Arrived' right after the first does not pass the next stop too", () => {
  // The button already names the next stop when the finger comes down again.
  assert.equal(add(store(), arrive(1), arrive(2, { at: T0 + 900 })).taps.length, 1);
  assert.equal(add(store(), arrive(1), arrive(2, { at: T0 + 60_000 })).taps.length, 2);
  assert.equal(add(store(), arrive(1), arrive(1, { at: T0 + 60_000 })).taps.length, 1, "the same stop once");
});

test("one answer for each booking: the same again is ignored, the other one replaces it", () => {
  assert.equal(add(store(), board(3), board(3, { at: T0 + 9_000 })).taps.length, 1);
  const s = add(store(), noShow(3), on(), board(3, { at: T0 + 9_000 }));
  assert.deepEqual(s.taps.map((x) => x.kind), ["on", "board"]);
  // "Not here" may already be with the server: then it stays, and "Hopped on" follows it.
  const sent = noShow(3);
  const both = t.addTap(store(sent), board(3, { at: T0 + 9_000 }), new Set([sent.tapId]));
  assert.deepEqual(both.taps.map((x) => x.kind), ["no_show", "board"]);
  assert.equal(add(store(), board(3), board(4)).taps.length, 2);
});

test("taps are sent in their order, and not before 5 seconds unless asked", () => {
  const s = add(store(), on({ tapId: "a" }), arrive(0, { tapId: "b", at: T0 + 1_000 }), on({ tapId: "c", at: T0 + 2_000 }));
  assert.deepEqual(t.nextToSend(s.taps, T0 + 1_000, false, never), { waitMs: 4_000 });
  assert.deepEqual(t.nextToSend(s.taps, T0 + t.UNDO_MS, false, never), { tap: s.taps[0] });
  assert.deepEqual(t.nextToSend(s.taps, T0, true, never), { tap: s.taps[0] }, "asked to send now");
  // The first one only, also when a later one is older by the clock.
  assert.deepEqual(t.nextToSend(s.taps.slice(1), T0 + 5_500, false, never), { waitMs: 500 });
  assert.equal(t.nextToSend([], T0, true, never), null);
  // The phone's clock was set back: the tap does not wait for hours.
  assert.deepEqual(t.nextToSend(s.taps, T0 - 3_600_000, false, never), { tap: s.taps[0] });
});

test("old server: its hop taps are skipped and hold back nothing else", () => {
  const s = add(store(), on({ tapId: "a" }), off({ tapId: "b", at: T0 + 400 }), board(3, { tapId: "c", at: T0 + 800 }));
  assert.deepEqual(t.nextToSend(s.taps, T0 + 60_000, false, t.isHop), { tap: s.taps[2] });
  assert.equal(t.nextToSend(s.taps.slice(0, 2), T0 + 60_000, true, t.isHop), null);
  // Another trip on the same list is judged by itself.
  const other = on({ runId: 8, tapId: "d" });
  assert.deepEqual(t.nextToSend([s.taps[0], other], T0 + 60_000, false, (x) => x.runId === 7), { tap: other });
});

test("old server: the hop counts go without a word when their trip ends, or after a day", () => {
  const s = store(on({ tapId: "a" }), board(3, { tapId: "b" }), on({ tapId: "c", runId: 8 }));
  const ended = (runId: number) => ({ sendsHops: false, ended: runId === 7 });
  const kept = t.forgetHops(s, T0 + 1, ended);
  assert.deepEqual(kept.taps.map((x) => x.tapId), ["b", "c"]);
  assert.deepEqual(kept.lost, []);
  assert.equal(t.forgetHops(s, T0 + 1, () => ({ sendsHops: false, ended: false })), s);
  assert.deepEqual(t.forgetHops(s, T0 + 25 * 3_600_000, () => ({ sendsHops: false, ended: false })).taps.map((x) => x.tapId), ["b"]);
  // A server that counts hops still gets them after the end: it answers for itself.
  assert.equal(t.forgetHops(s, T0 + 25 * 3_600_000, () => ({ sendsHops: true, ended: true })), s);
});

test("Undo takes back the newest tap of this trip, for 5 seconds", () => {
  const s = add(store(), on({ tapId: "a" }), on({ tapId: "b", at: T0 + 1_000 }), on({ tapId: "x", runId: 8, at: T0 + 2_000 }));
  const first = t.undoLast(s, 7, T0 + 3_000, NONE);
  assert.equal(first.undone?.tapId, "b");
  assert.deepEqual(first.store.taps.map((x) => x.tapId), ["a", "x"]);
  assert.equal(t.undoLast(first.store, 7, T0 + 3_000, NONE).undone?.tapId, "a");
  assert.equal(t.undoLast(s, 7, T0 + 6_000, NONE).undone, null, "too late");
  assert.equal(t.undoLast(store(), 7, T0, NONE).undone, null);
});

test("Undo never takes back a tap the server may have, nor an older one in its place", () => {
  const s = add(store(), on({ tapId: "a" }), on({ tapId: "b", at: T0 + 1_000 }));
  const none = t.undoLast(s, 7, T0 + 2_000, new Set(["b"]));
  assert.equal(none.undone, null);
  assert.equal(none.store, s);
  assert.equal(t.undoLast(s, 7, T0 + 2_000, new Set(["a"])).undone?.tapId, "b");
});

test("the Undo bar joins quick taps of the same kind", () => {
  const s = add(store(), arrive(0), on({ at: T0 + 500 }), on({ at: T0 + 1_000 }), on({ at: T0 + 1_500 }));
  assert.deepEqual(t.undoOffer(s.taps, 7, T0 + 2_000, NONE), { tap: s.taps[3], count: 3 });
  assert.equal(t.undoOffer(s.taps, 7, T0 + 5_600, NONE)?.count, 2, "the first is past its 5 seconds");
  assert.equal(t.undoOffer(s.taps, 7, T0 + 2_000, new Set([s.taps[1].tapId]))?.count, 2);
  assert.equal(t.undoOffer(s.taps, 7, T0 + 9_000, NONE), null);
  assert.equal(t.undoOffer(s.taps, 8, T0 + 2_000, NONE), null);
});

test("once one tap waits longer than 10 seconds, every tap not sent yet is told, without the ones that are never sent", () => {
  const s = store(on(), on({ at: T0 + 2_000 }), arrive(0, { at: T0 + 9_000 }), on({ runId: 8 }));
  assert.equal(t.waitingTaps(s.taps, T0 + 9_000, never), 0);
  // Two were made only just now, and are on the phone like the others.
  assert.equal(t.waitingTaps(s.taps, T0 + 10_001, never), 4);
  assert.equal(t.waitingTaps(s.taps, T0 + 12_001, never), 4);
  // The "Arrived" alone is not late yet.
  assert.equal(t.waitingTaps(s.taps, T0 + 12_001, t.isHop), 0);
  assert.equal(t.waitingTaps(s.taps, T0 + 60_000, t.isHop), 1);
  // The phone's clock was put right while they waited: they wait no less.
  assert.equal(t.waitingTaps(s.taps, T0 - 3_600_000, never), 4);
  assert.equal(t.waitingTaps(s.taps, T0 - 1_000, never), 0);
  assert.equal(t.waitingText(3), "3 taps saved. They will send when the signal is back.");
  assert.equal(t.waitingText(1), "1 tap saved. It will send when the signal is back.");
});

test("the screen is drawn again when Undo ends and when the waiting line starts", () => {
  const taps = [on({ at: T0 }), on({ at: T0 + 2_000 })];
  assert.equal(t.nextChangeMs(taps, T0), t.UNDO_MS);
  assert.equal(t.nextChangeMs(taps, T0 + 5_000), 2_000);
  assert.equal(t.nextChangeMs(taps, T0 + 7_000), 3_001);
  assert.equal(t.nextChangeMs(taps, T0 + 60_000), null);
});

// --- Saved on the phone --------------------------------------------------------------------

test("the saved list comes back whole, for its own driver only", () => {
  const s: t.TapStore = {
    ...store(on(), off({ reservationId: 4 }), board(3), noShow(5), arrive(2)),
    lost: [{ runId: 7, reason: "full", count: 1 }],
  };
  assert.deepEqual(t.parseTapStore(JSON.stringify(s), "d1"), s);
  assert.equal(t.parseTapStore(JSON.stringify(s), "d2"), null);
  assert.equal(t.parseTapStore(null, "d1"), null);
  assert.equal(t.parseTapStore("{broken", "d1"), null);
  assert.equal(t.parseTapStore(JSON.stringify({ ...s, v: 2 }), "d1"), null);
});

test("one broken tap does not lose the others", () => {
  const good = on({ tapId: "good-tap-1" });
  const raw = JSON.stringify({
    v: 1, owner: "d1", lost: [{ runId: 7 }, { runId: 7, reason: "full", count: 2 }],
    taps: [null, good, { ...good, tapId: 5 }, { ...good, kind: "dance" }, { ...good, kind: "arrive" }, { ...good, kind: "board" }],
  });
  assert.deepEqual(t.parseTapStore(raw, "d1"), { v: 1, owner: "d1", taps: [good], lost: [{ runId: 7, reason: "full", count: 2 }] });
});

// --- What the screen shows -------------------------------------------------------------------

test("on and off: from the server's count, or from the list on an old server", () => {
  const list = [ticket(1, { status: "boarded" }), ticket(2, { status: "boarded", seats: [], standing: [1] })];
  for (const m of [trip(list), updated(trip(list))]) {
    const p = t.projectRun(m, [on(), on(), off()]);
    assert.deepEqual(p.load, load({ onBoard: 3, seated: 3, standing: 0, placesFree: 26, carried: 4 }));
    assert.equal(p.pendingCount, 3);
  }
  // The server knows more than the list: its number is the base.
  const p = t.projectRun(trip([], { load: load({ onBoard: 9, seated: 9, placesFree: 20, carried: 11 }) }), [on()]);
  assert.deepEqual([p.load.onBoard, p.load.placesFree, p.load.carried], [10, 19, 12]);
  // Nothing waiting: the count as it is.
  const m = updated(trip(list));
  assert.equal(t.projectRun(m, []).load, m.load);
});

test("a 20th rider stands, and a standing one gets off first", () => {
  const m = trip([], { load: load({ onBoard: 19, seated: 19, placesFree: 10, carried: 19 }) });
  assert.deepEqual([t.projectRun(m, [on()]).load.seated, t.projectRun(m, [on()]).load.standing], [19, 1]);
  assert.deepEqual([t.projectRun(m, [on(), off()]).load.seated, t.projectRun(m, [on(), off()]).load.standing], [19, 0]);
});

test("off at 0 stays 0, and does not eat the next person", () => {
  const p = t.projectRun(updated(trip()), [off(), on()]);
  assert.deepEqual([p.load.onBoard, p.load.placesFree], [1, 28]);
});

test("full: 27 on board and 2 kept for bookings; one more is not counted, as on the server", () => {
  const held = [ticket(1), ticket(2)];
  const m = trip(held, { load: load({ onBoard: 26, seated: 19, standing: 7, booked: 2, placesFree: 1, carried: 26 }) });
  assert.equal(t.projectRun(m, []).load.full, false);
  const full = t.projectRun(m, [on()]).load;
  assert.deepEqual([full.onBoard, full.booked, full.placesFree, full.full], [27, 2, 0, true]);
  assert.equal(t.projectRun(m, [on(), on()]).load.onBoard, 27);
  // The booked two take the places kept for them.
  const both = t.projectRun(m, [on(), board(1), board(2)]).load;
  assert.deepEqual([both.onBoard, both.booked, both.full], [29, 0, true]);
  // "Not here" gives the place to the next person.
  assert.deepEqual(t.projectRun(m, [on(), noShow(1)]).load.placesFree, 1);
});

test("a booked passenger gets on: all their places, once, also when the list already has it", () => {
  const list = [ticket(1, { seats: [1, 2] }), ticket(5, { pickupIndex: 2 })];
  for (const m of [trip(list), updated(trip(list))]) {
    const p = t.projectRun(m, [board(1)]);
    assert.deepEqual([p.load.onBoard, p.load.booked, p.load.placesFree], [2, 1, 27]);
    assert.equal(p.reservations[0].status, "boarded");
    // Gets on before her own stop: her seat was still free here.
    assert.equal(t.projectRun(m, [board(5)]).load.placesFree, 26);
  }
  const done = updated(trip([ticket(1, { status: "boarded" })]));
  assert.deepEqual(t.projectRun(done, [board(1)]).load, done.load);
  // Said "not here", then she came.
  const back = t.projectRun(updated(trip([ticket(1, { status: "no_show" })])), [board(1)]);
  assert.deepEqual([back.load.onBoard, back.load.placesFree, back.load.booked], [1, 28, 0]);
});

test("not here: the places are free again", () => {
  const p = t.projectRun(updated(trip([ticket(1), ticket(2, { pickupIndex: 3 })])), [noShow(1), noShow(2)]);
  assert.deepEqual([p.load.booked, p.load.placesFree, p.reservations.map((r) => r.status)], [0, 29, ["no_show", "no_show"]]);
});

test("got off by name: one place of that booking", () => {
  const m = updated(trip([ticket(1, { status: "boarded", seats: [1], standing: [2] }), ticket(2, { status: "boarded" })]));
  const one = t.projectRun(m, [off({ reservationId: 1 })]);
  assert.deepEqual([one.load.onBoard, one.reservations[0].status, one.reservations[0].standing], [2, "boarded", []]);
  assert.equal(t.projectRun(m, [off({ reservationId: 1 }), off({ reservationId: 1 })]).reservations[0].status, "completed");
});

test("old server: who was tapped off and is let off again on arrival does not eat the next person", () => {
  const m = trip([ticket(1, { status: "boarded", dropoffIndex: 1 })]);
  const { load: after } = t.projectRun(m, [off(), arrive(0), on(), on()]);
  assert.deepEqual([after.onBoard, after.seated, after.standing, after.placesFree], [2, 2, 0, 27]);
});

test("old server: tapped off by name, then let off on arrival, is one person", () => {
  const m = trip([
    ticket(1, { status: "boarded", dropoffIndex: 1 }), ticket(2, { status: "boarded" }), ticket(3, { status: "boarded" }),
  ]);
  const taps = [off({ reservationId: 1 }), arrive(0)];
  assert.equal(t.projectRun(m, taps).load.onBoard, 2);
  // "Arrived" was sent, the count stays on the phone: still one person.
  const arrived = t.withAnswer(m, taps[1], { run: { ...m.run, currentStopIndex: 1 } } as t.TapAnswer);
  assert.equal(t.projectRun(arrived, [taps[0]]).load.onBoard, 2);
});

test("arrived: the next stop, with the places booked from there kept", () => {
  const list = [
    ticket(1, { status: "boarded", dropoffIndex: 1 }), ticket(2, { pickupIndex: 1 }), ticket(3, { dropoffIndex: 1 }),
  ];
  const now = t.projectRun(updated(trip(list)), [arrive(0)]);
  assert.deepEqual([now.currentStopIndex, now.status], [1, "on_route"]);
  // Updated server: whoever is due here stays on board until "− 1 got off".
  assert.deepEqual([now.load.onBoard, now.load.placesFree], [1, 27]);
  // Old server: they are off when the e-jeep arrives.
  const old = t.projectRun(trip(list), [arrive(0)]);
  assert.deepEqual([old.load.onBoard, old.load.placesFree, old.reservations[0].status], [0, 28, "completed"]);
  // The phone counts like the old server does after that stop.
  assert.deepEqual(old.load, manifestLoad(trip(old.reservations.map((r) => ({ ...r })), { at: 1 })));
});

test("arrived twice, or already there: never one stop too far", () => {
  const m = updated(trip([], { at: 2 }));
  assert.equal(t.projectRun(m, [arrive(1)]).currentStopIndex, 2);
  assert.equal(t.projectRun(m, [arrive(1), arrive(2)]).currentStopIndex, 3);
});

test("arrived at the last stop: the trip is finished", () => {
  const p = t.projectRun(updated(trip([ticket(1, { status: "boarded" }), ticket(2)], { at: 3 })), [on(), arrive(3)]);
  assert.deepEqual([p.status, p.currentStopIndex], ["completed", 4]);
  assert.deepEqual([p.load.onBoard, p.load.booked, p.load.carried], [0, 0, 2]);
  assert.deepEqual(p.reservations.map((r) => r.status), ["completed", "no_show"]);
});

// --- What an answer means ---------------------------------------------------------------------

const ANY = [on(), off(), board(3), noShow(3), arrive(1)];

test("no signal, a time-out, a busy or broken server: the tap stays and is sent again", () => {
  const abort = Object.assign(new Error("Aborted"), { name: "AbortError" });
  for (const tap of ANY) {
    for (const error of [new TypeError("Network request failed"), abort, new Error("No answer"), answer(500), answer(502, null), answer(503), answer(408)]) {
      assert.deepEqual(t.outcomeOf(tap, error), { outcome: "retry" });
    }
    assert.deepEqual(t.outcomeOf(tap, answer(401)), { outcome: "retry" }, "the session first");
    assert.deepEqual(t.outcomeOf(tap, answer(429)), { outcome: "retry" });
    assert.deepEqual(t.outcomeOf(tap, answer(429, { error: "x" }, { "Retry-After": "40" })), { outcome: "retry", afterMs: 40_000 });
    assert.deepEqual(t.outcomeOf(tap, answer(503, { error: "x" }, { "Retry-After": "soon" })), { outcome: "retry" });
  }
});

test("a Wi-Fi sign-in page is not an answer from MOVE", () => {
  for (const tap of ANY) assert.deepEqual(t.outcomeOf(tap, answer(403, "<html>Log in</html>")), { outcome: "retry" });
  assert.deepEqual(t.outcomeOf(board(3), answer(404, "<html>Log in</html>")), { outcome: "retry" });
});

test("no such address for hops: an old server; the tap stays but holds back nothing", () => {
  for (const tap of [on(), off()]) {
    assert.deepEqual(t.outcomeOf(tap, answer(404, "Cannot POST /api/fixed-loop/runs/7/hops")), { outcome: "old_server" });
    assert.deepEqual(t.outcomeOf(tap, answer(404, { error: "Not found" })), { outcome: "old_server" });
    assert.deepEqual(t.outcomeOf(tap, answer(404, { error: "Run not found", code: "RUN_NOT_FOUND" })), { outcome: "drop", reason: "other" });
  }
  assert.deepEqual(t.outcomeOf(board(3), answer(404)), { outcome: "drop", reason: "other" });
});

test("403: not this driver's trip any more, so the rest of its taps go too", () => {
  for (const tap of ANY) assert.deepEqual(t.outcomeOf(tap, answer(403)), { outcome: "drop", reason: "not_your_run", restOfRun: true });
  // A tap that waited for days without signal: the trip is still the driver's, it is only over.
  for (const tap of ANY) assert.deepEqual(t.outcomeOf(tap, answer(403, { code: "RUN_TOO_OLD" })), { outcome: "drop", reason: "run_ended", restOfRun: true });
});

test("409 for a hop: full, ended, or nobody on board", () => {
  const refused = (code?: string) => answer(409, { error: "No", ...(code ? { code } : {}) });
  assert.deepEqual(t.outcomeOf(on(), refused("FULL")), { outcome: "drop", reason: "full" });
  assert.deepEqual(t.outcomeOf(on(), refused("RUN_NOT_ACTIVE")), { outcome: "drop", reason: "run_ended", restOfRun: true });
  assert.deepEqual(t.outcomeOf(off(), refused("NOBODY_ON_BOARD")), { outcome: "drop", reason: "already_changed" });
  assert.deepEqual(t.outcomeOf(off(), refused()), { outcome: "drop", reason: "already_changed" });
});

test("409 for 'Arrived': read the trip again; already past that stop is done", () => {
  const e = answer(409, { error: "The current stop changed." });
  assert.deepEqual(t.outcomeOf(arrive(1), e), { outcome: "read_again" });
  assert.deepEqual(t.outcomeOf(arrive(1), e, trip([], { at: 2 })), { outcome: "ok" });
  assert.deepEqual(t.outcomeOf(arrive(3), e, trip([], { at: 4, status: "completed" })), { outcome: "ok" });
  assert.deepEqual(t.outcomeOf(arrive(1), answer(409, { error: "x", code: "RUN_NOT_ACTIVE" }), trip([], { at: 4, status: "completed" })), { outcome: "ok" });
  assert.deepEqual(t.outcomeOf(arrive(1), e, trip([], { at: 1 })), { outcome: "drop", reason: "already_changed" });
  assert.deepEqual(t.outcomeOf(arrive(1), e, trip([], { at: 1, status: "cancelled" })), { outcome: "drop", reason: "run_ended", restOfRun: true });
});

test("409 for a check-in: read the list again; already on board is done", () => {
  const e = answer(409, { error: "This reservation is not awaiting boarding." });
  assert.deepEqual(t.outcomeOf(board(3), e), { outcome: "read_again" });
  const saw = (tap: t.RunTap, status: Ticket["status"], runStatus: t.ManifestLike["run"]["status"] = "on_route") =>
    t.outcomeOf(tap, e, trip([ticket(3, { status })], { status: runStatus }));
  assert.deepEqual(saw(board(3), "boarded"), { outcome: "ok" });
  assert.deepEqual(saw(board(3), "completed", "completed"), { outcome: "ok" });
  assert.deepEqual(saw(noShow(3), "no_show"), { outcome: "ok" });
  assert.deepEqual(saw(noShow(3), "no_show", "completed"), { outcome: "ok" }, "the end of the trip said the same");
  assert.deepEqual(saw(board(3), "cancelled"), { outcome: "drop", reason: "cancelled" });
  assert.deepEqual(saw(board(3), "confirmed"), { outcome: "drop", reason: "already_changed" });
  assert.deepEqual(saw(board(3), "no_show", "completed"), { outcome: "drop", reason: "run_ended", restOfRun: true });
  assert.deepEqual(t.outcomeOf(board(3), e, trip([])), { outcome: "drop", reason: "already_changed" });
});

test("409 for a check-in with a reason needs no second look", () => {
  assert.deepEqual(t.outcomeOf(board(3), answer(409, { error: "x", code: "FULL" })), { outcome: "drop", reason: "full" });
  assert.deepEqual(t.outcomeOf(board(3), answer(409, { error: "x", code: "ALREADY_BOOKED" })), { outcome: "drop", reason: "already_booked" });
});

test("any other refusal: this tap goes, the next ones are sent", () => {
  for (const tap of ANY) assert.deepEqual(t.outcomeOf(tap, answer(400)), { outcome: "drop", reason: "other" });
  assert.deepEqual(t.outcomeOf(arrive(1), answer(422)), { outcome: "drop", reason: "other" });
});

test("an answer counts only when it is about this tap", () => {
  const l = load({ onBoard: 1 });
  const tap = on({ tapId: "tap-abcdef" });
  assert.deepEqual(t.checkedAnswer(tap, { tapId: "tap-abcdef", kind: "on", load: l, reservationId: 9 }), { load: l });
  // A Wi-Fi sign-in page comes back as text with status 200.
  for (const bad of ["<html>Log in</html>", null, {}, { tapId: "other", load: l }, { tapId: "tap-abcdef" }]) {
    assert.equal(t.checkedAnswer(tap, bad), null);
  }
  const b = ticket(3, { status: "boarded" });
  assert.deepEqual(t.checkedAnswer(board(3), { reservation: b }), { ticket: b });
  assert.equal(t.checkedAnswer(board(3), { reservation: ticket(4) }), null);
  assert.equal(t.checkedAnswer(board(3), "x"), null);
  const run = trip([], { at: 2 }).run;
  assert.deepEqual(t.checkedAnswer(arrive(1), { run: { ...run, id: 7 } }), { run: { ...run, id: 7 } });
  assert.equal(t.checkedAnswer(arrive(1), { run: { ...run, id: 8 } }), null);
});

// --- After the answer ---------------------------------------------------------------------------

test("the answer goes into the saved trip, so the number does not jump when the tap leaves the list", () => {
  const m = updated(trip([ticket(1), ticket(2, { pickupIndex: 1 })]));
  const fresh = load({ onBoard: 4, seated: 4, booked: 2, placesFree: 24, carried: 4 });
  assert.deepEqual(t.withAnswer(m, on(), { load: fresh }).load, fresh, "others may have changed it too");
  for (const [tap, reply] of [
    [board(1), { ticket: ticket(1, { status: "boarded" }) }],
    [arrive(0), { run: { ...m.run, currentStopIndex: 1 } }],
  ] as [t.RunTap, t.TapAnswer][]) {
    const shown = t.projectRun(m, [tap]);
    const after = t.projectRun(t.withAnswer(m, tap, reply), []);
    assert.deepEqual([after.load, after.currentStopIndex, after.reservations], [shown.load, shown.currentStopIndex, shown.reservations]);
  }
});

test("the answer to a check-in has no name in it: the passenger keeps the one in the list", () => {
  const maria = { ...ticket(1), passengerName: "Maria" } as Ticket;
  const m = updated(trip([maria, ticket(2)]));
  const nameIn = (reply: object, tap: t.RunTap) =>
    (t.withAnswer(m, tap, { ticket: reply } as t.TapAnswer).reservations[0] as { passengerName?: string | null }).passengerName;
  assert.equal(nameIn(ticket(1, { status: "boarded" }), board(1)), "Maria");
  assert.equal(nameIn(ticket(1, { status: "no_show" }), noShow(1)), "Maria");
  assert.equal(nameIn({ ...ticket(1, { status: "boarded" }), passengerName: null }, board(1)), "Maria");
  // A server that does send it is believed.
  assert.equal(nameIn({ ...ticket(1, { status: "boarded" }), passengerName: "Maria Cruz" }, board(1)), "Maria Cruz");
});

test("got off by name, and the list already has it: one place of the booking, not two", () => {
  const before = updated(trip([ticket(1, { status: "boarded", seats: [1, 2] }), ticket(2)]));
  const tap = off({ reservationId: 1 });
  const fresh = load({ onBoard: 1, seated: 1, booked: 1, placesFree: 27, carried: 2 });
  // A newer list came in while the answer was on its way; Ana cancelled too.
  const newer = trip([ticket(1, { status: "boarded", seats: [1] }), ticket(2, { status: "cancelled" })], { load: fresh });
  const after = t.withAnswer(newer, tap, { load: fresh }, before);
  assert.deepEqual(after.reservations.map((r) => [r.status, r.seats]), [["boarded", [1]], ["cancelled", [2]]]);
  assert.deepEqual(after.load, fresh);
  // The usual way: the list does not have it yet.
  assert.deepEqual(t.withAnswer(before, tap, { load: fresh }, before).reservations[0].seats, [1]);
});

test("an old server's trip never gets a count of ours: that would look like an updated server", () => {
  const m = trip([ticket(1)]);
  assert.equal("load" in t.withAnswer(m, board(1), { ticket: ticket(1, { status: "boarded" }) }), false);
  assert.equal(t.withAnswer(m, board(1), { ticket: ticket(1, { status: "boarded" }) }).reservations[0].status, "boarded");
});

test("a tap that is done leaves the list; a refused one is told", () => {
  const s = store(on({ tapId: "a" }), on({ tapId: "b" }));
  assert.deepEqual(t.settleTap(s, s.taps[0], { outcome: "ok" }, never), { ...s, taps: [s.taps[1]] });
  const lost = t.settleTap(s, s.taps[0], { outcome: "drop", reason: "full" }, never);
  assert.deepEqual([lost.taps, lost.lost], [[s.taps[1]], [{ runId: 7, reason: "full", count: 1 }]]);
  assert.deepEqual(t.settleTap(lost, s.taps[1], { outcome: "drop", reason: "full" }, never).lost, [{ runId: 7, reason: "full", count: 2 }]);
  // A booking of two people that found no place.
  const two = store(board(3, { places: 2 }));
  assert.deepEqual(t.settleTap(two, two.taps[0], { outcome: "drop", reason: "full" }, never).lost, [{ runId: 7, reason: "full", count: 2 }]);
});

test("a trip that ended takes only its own taps with it", () => {
  const s = store(on({ tapId: "a" }), arrive(1, { tapId: "b" }), on({ tapId: "c", runId: 8 }));
  const after = t.settleTap(s, s.taps[0], { outcome: "drop", reason: "run_ended", restOfRun: true }, never);
  assert.deepEqual([after.taps, after.lost], [[s.taps[2]], [{ runId: 7, reason: "run_ended", count: 2 }]]);
  // Counts that an old server never takes are not "lost".
  const old = store(on(), arrive(1), on());
  assert.deepEqual(t.settleTap(old, old.taps[1], { outcome: "drop", reason: "run_ended", restOfRun: true }, t.isHop), {
    ...old, taps: [], lost: [{ runId: 7, reason: "run_ended", count: 1 }],
  });
});

test("one plain sentence for each reason", () => {
  const say = (reason: t.LostReason, count: number, name?: string) => t.lostText({ runId: 7, reason, count, ...(name ? { name } : {}) });
  assert.equal(say("run_ended", 2), "2 taps could not be saved. The trip had already ended.");
  assert.equal(say("run_ended", 1), "1 tap could not be saved. The trip had already ended.");
  assert.equal(say("full", 1), "No place left. 1 person was not counted.");
  assert.equal(say("full", 3), "No place left. 3 people were not counted.");
  assert.equal(say("not_your_run", 1), "1 tap could not be saved. This trip is not yours any more.");
  assert.equal(say("already_changed", 1), "1 tap could not be saved. The trip had already changed.");
  assert.equal(say("cancelled", 1, "Ana"), "Ana cancelled this booking.");
  assert.equal(say("already_booked", 1, "Ana"), "Ana already has another place on this trip.");
  assert.equal(say("cancelled", 1), "This passenger cancelled this booking.");
  assert.equal(say("other", 1), "1 tap could not be saved.");
  const s = store(board(3));
  assert.deepEqual(t.settleTap(s, s.taps[0], { outcome: "drop", reason: "cancelled" }, never).lost, [
    { runId: 7, reason: "cancelled", count: 1, name: "Ana" },
  ]);
});

test("times agreed for the tap list", () => {
  assert.deepEqual([t.UNDO_MS, t.BOUNCE_MS, t.TAP_TIMEOUT_MS, t.RETRY_MS], [5_000, 300, 12_000, [2_000, 5_000, 10_000, 30_000]]);
  assert.deepEqual([0, 1, 2, 3, 9].map(t.retryDelayMs), [2_000, 5_000, 10_000, 30_000, 30_000]);
});

