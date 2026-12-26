import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { FixedLoopReservation } from "@workspace/api-client-react";
import { manifestLoad } from "./old-server";
import { TAP_STORE_KEY, TAP_TIMEOUT_MS, withAnswer, type ManifestLike, type RunTap } from "./run-taps-core";
import { createTapEngine, shownRun, waitingFor, type TapStorage } from "./run-taps-engine";

// --- A phone, its storage and a server ---------------------------------------------------------

const T0 = 1_800_000_000_000;
type Trip = ManifestLike<FixedLoopReservation>;

const token = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
const httpError = (status: number, data: unknown = { error: "No" }, headers: Record<string, string> = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { status, data, headers: new Headers(headers) });
const noSignal = () => new TypeError("Network request failed");

const ticket = (id: number, over: Partial<FixedLoopReservation> = {}) =>
  ({ id, status: "confirmed", seats: [id], standing: [], pickupIndex: 0, dropoffIndex: 4, ...over }) as FixedLoopReservation;

/** Five stops. `old`: a server that does not count hops. */
function trip(runId: number, reservations: FixedLoopReservation[] = [], over: { at?: number; old?: boolean } = {}): Trip {
  const m = {
    run: { id: runId, currentStopIndex: over.at ?? 0, status: "on_route", stops: [0, 1, 2, 3, 4].map((i) => ({ name: `S${i}` })) },
    reservations,
  } as unknown as Trip;
  return over.old ? m : { ...m, load: manifestLoad(m) };
}

/** The storage outlives the app; `hold` makes the phone slow to save. */
function phoneStorage() {
  const data = new Map<string, string>();
  let gate: Promise<void> | null = null;
  let broken = false;
  const storage: TapStorage = {
    getItem: async (key) => data.get(key) ?? null,
    async setItem(key, value) {
      if (gate) await gate;
      if (broken) throw new Error("The phone is full");
      data.set(key, value);
    },
    removeItem: async (key) => void data.delete(key),
  };
  return {
    storage,
    saved: (): RunTap[] => JSON.parse(data.get(TAP_STORE_KEY) ?? `{"taps":[]}`).taps,
    has: () => data.has(TAP_STORE_KEY),
    breakIt: () => void (broken = true),
    hold() {
      let release!: () => void;
      gate = new Promise((resolve) => (release = resolve));
      return () => {
        gate = null;
        release();
      };
    },
  };
}

interface Options {
  phone?: ReturnType<typeof phoneStorage>;
  owner?: string | null;
  trips?: Trip[];
}

async function app({ phone = phoneStorage(), owner = "d1", trips = [trip(7)] }: Options = {}) {
  /** `moved`: how far somebody, or the signal, has moved the phone's date and time. */
  const clock = { now: T0, moved: 0 };
  const timers: { fn: () => void; at: number }[] = [];
  const world = { online: true, session: "d1" as string | null, readsSession: Promise.resolve(), beforeApply: async () => {} };
  /** What the phone last read, and what the server really has. */
  const cache = new Map(trips.map((m) => [(m.run as { id: number }).id, m]));
  const seen = new Set<string>();
  const calls: { tap: RunTap; at: number }[] = [];
  const refreshed: number[] = [];
  /** Trips after which the list of trips was read again too. */
  const runLists: number[] = [];
  let busy = 0;
  let mostAtOnce = 0;
  let renewed = 0;

  /** A good server: one person for each tapId, however often it is sent. */
  const serve = async (tap: RunTap): Promise<unknown> => {
    const now = cache.get(tap.runId)!;
    const first = !seen.has(tap.tapId);
    seen.add(tap.tapId);
    if (tap.kind === "on" || tap.kind === "off") {
      const step = first ? (tap.kind === "on" ? 1 : -1) : 0;
      const { onBoard, placesFree, ...load } = now.load!;
      return { tapId: tap.tapId, kind: tap.kind, load: { ...load, onBoard: onBoard + step, placesFree: placesFree - step } };
    }
    if (tap.kind === "arrive") return { run: { ...now.run, currentStopIndex: tap.fromIndex + 1 } };
    return { reservation: ticket(tap.reservationId, { status: tap.kind === "board" ? "boarded" : "no_show" }) };
  };
  const server = {
    send: (tap: RunTap, _signal: AbortSignal): Promise<unknown> => serve(tap),
    read: async (runId: number): Promise<Trip> => cache.get(runId)!,
  };

  const engine = createTapEngine<Trip>({
    storage: phone.storage,
    async send(tap, signal) {
      calls.push({ tap, at: clock.now - T0 });
      busy += 1;
      mostAtOnce = Math.max(mostAtOnce, busy);
      try {
        return await server.send(tap, signal);
      } finally {
        busy -= 1;
      }
    },
    readTrip: (runId) => server.read(runId),
    savedTrip: (runId) => cache.get(runId),
    async apply(tap, answer, before) {
      await world.beforeApply();
      cache.set(tap.runId, withAnswer(cache.get(tap.runId)!, tap, answer, before));
    },
    refresh(runId, runsToo) {
      refreshed.push(runId);
      if (runsToo) runLists.push(runId);
    },
    getAccessToken: () => world.readsSession.then(() => (world.session ? token(world.session) : null)),
    renewSession: async () => void (renewed += 1),
    isOnline: () => world.online,
    newId: () => `tap-${phone.saved().length}-${clock.now}-${Math.random()}`,
    now: () => clock.now + clock.moved,
    uptime: () => clock.now - T0,
    setTimer(fn, ms) {
      const timer = { fn, at: clock.now + ms };
      timers.push(timer);
      return timer;
    },
    clearTimer(timer) {
      const i = timers.indexOf(timer as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  });

  const settle = async () => {
    for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  /** Moves the clock, with every timer on its way at its own time. */
  const pass = async (ms: number) => {
    const until = clock.now + ms;
    await settle();
    for (;;) {
      const next = timers.filter((x) => x.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers.splice(timers.indexOf(next), 1);
      clock.now = Math.max(clock.now, next.at);
      next.fn();
      await settle();
    }
    clock.now = until;
    await settle();
  };
  const hop = async (kind: "on" | "off" = "on", runId = 7) => {
    const result = await engine.add({ runId, kind });
    await settle();
    return result;
  };
  engine.start();
  void engine.setOwner(owner);
  await settle();
  return {
    engine, phone, clock, world, cache, server, serve, calls, refreshed, runLists, settle, pass, hop,
    onBoard: (runId = 7) => shownRun(engine.getState(), runId, cache.get(runId)!).load.onBoard,
    lost: () => engine.getState().lost.map(({ reason, count }) => [reason, count]),
    mostAtOnce: () => mostAtOnce,
    renewed: () => renewed,
  };
}

// --- Saved first -------------------------------------------------------------------------------

test("a tap is saved on the phone before the screen shows it", async () => {
  const a = await app();
  const release = a.phone.hold();
  const adding = a.engine.add({ runId: 7, kind: "on" });
  await a.settle();
  assert.equal(a.onBoard(), 0, "not saved yet, so not shown yet");
  release();
  assert.equal((await adding).ok, true);
  assert.equal(a.phone.saved().length, 1);
  assert.equal(a.onBoard(), 1);
});

test("a tap that is being saved stays hidden while another one is answered", async () => {
  const a = await app();
  await a.hop();
  await a.pass(4_000);
  const release = a.phone.hold();
  const adding = a.engine.add({ runId: 7, kind: "on" });
  await a.pass(1_000);
  assert.equal(a.calls.length, 1);
  assert.equal(a.onBoard(), 1);
  release();
  await adding;
  assert.equal(a.onBoard(), 2);
});

test("a phone that cannot save still counts and sends", async () => {
  const a = await app();
  a.phone.breakIt();
  await a.hop();
  assert.equal(a.onBoard(), 1);
  await a.pass(5_000);
  assert.equal(a.calls.length, 1);
});

test("a tap is sent after 5 seconds, and leaves the phone when the server has it", async () => {
  const a = await app();
  await a.hop();
  await a.pass(4_999);
  assert.equal(a.calls.length, 0);
  await a.pass(1);
  assert.equal(a.calls.length, 1);
  assert.equal(a.engine.getState().taps.length, 0);
  assert.equal(a.phone.has(), false);
  assert.equal(a.onBoard(), 1, "the number stays: it is the server's now");
  assert.deepEqual(a.refreshed, [7]);
});

test("double taps: one within 300 ms, two people after that", async () => {
  const a = await app();
  const [first, second] = await Promise.all([a.engine.add({ runId: 7, kind: "on" }), a.engine.add({ runId: 7, kind: "on" })]);
  assert.deepEqual([first.ok, second], [true, { ok: false, reason: "double_tap" }]);
  await a.pass(400);
  await a.hop();
  assert.equal(a.onBoard(), 2);
  await a.pass(10_000);
  assert.equal(new Set(a.calls.map((c) => c.tap.tapId)).size, 2);
});

test("Undo: taken back on the phone, and never sent", async () => {
  const a = await app();
  await a.hop();
  await a.pass(1_000);
  await a.hop();
  const undone = await a.engine.undo(7);
  assert.equal(undone?.kind, "on");
  assert.equal(a.onBoard(), 1);
  assert.equal(a.phone.saved().length, 1);
  await a.pass(60_000);
  assert.equal(a.calls.length, 1);
  assert.equal(await a.engine.undo(7), null);
});

test("Undo is over as soon as the tap is on its way", async () => {
  const a = await app();
  a.server.send = () => new Promise(() => undefined);
  await a.hop();
  void a.engine.flushNow();
  await a.settle();
  assert.equal(a.calls.length, 1);
  assert.equal(await a.engine.undo(7), null);
  assert.equal(a.onBoard(), 1);
});

// --- Lost answers ---------------------------------------------------------------------------------

test("the answer is lost: the same tap id again, one person on the server, one on the screen", async () => {
  const a = await app();
  a.server.send = async (tap) => {
    const answer = await a.serve(tap);
    // It arrived, and the next poll already shows it. Only the answer did not come back.
    if (a.calls.length === 1) {
      a.cache.set(7, withAnswer(a.cache.get(7)!, tap, answer as never));
      throw noSignal();
    }
    const now = a.cache.get(7)!;
    return { tapId: tap.tapId, kind: tap.kind, load: now.load };
  };
  await a.hop();
  await a.pass(5_000);
  assert.equal(a.onBoard(), 1, "not counted twice while it waits for the next try");
  await a.pass(2_000);
  assert.equal(a.calls.length, 2);
  assert.equal(a.calls[0].tap.tapId, a.calls[1].tap.tapId);
  assert.equal(a.engine.getState().taps.length, 0);
  assert.equal(a.onBoard(), 1);
});

test("a poll that already has the tap being sent does not count it twice", async () => {
  const a = await app();
  let answer!: (value: unknown) => void;
  a.server.send = () => new Promise((resolve) => (answer = resolve));
  await a.hop();
  await a.pass(5_000);
  const reply = (await a.serve(a.calls[0].tap)) as { load: never };
  a.cache.set(7, { ...a.cache.get(7)!, load: reply.load });
  assert.equal(a.onBoard(), 1);
  // One more person meanwhile.
  await a.hop();
  assert.equal(a.onBoard(), 2);
  answer(reply);
  await a.settle();
  assert.equal(a.onBoard(), 2);
});

test("tries again after 2, 5, 10 and then every 30 seconds", async () => {
  const a = await app();
  a.server.send = async () => { throw noSignal(); };
  await a.hop();
  await a.pass(110_000);
  assert.deepEqual(a.calls.map((c) => c.at), [5_000, 7_000, 12_000, 22_000, 52_000, 82_000, 112_000].filter((at) => at <= 110_000));
  assert.equal(new Set(a.calls.map((c) => c.tap.tapId)).size, 1);
});

test("the server says when: not sooner, also when the signal comes back", async () => {
  const a = await app();
  a.server.send = async () => { throw httpError(429, { error: "Slow down" }, { "Retry-After": "40" }); };
  await a.hop();
  await a.pass(6_000);
  a.engine.wake();
  await a.pass(38_000);
  assert.equal(a.calls.length, 1);
  await a.pass(1_000);
  assert.equal(a.calls.length, 2);
});

test("the signal puts the phone's clock back an hour: the next try does not wait an hour", async () => {
  const a = await app();
  a.server.send = async () => { throw noSignal(); };
  await a.hop();
  await a.pass(5_000);
  a.clock.moved = -3_600_000;
  await a.pass(7_000);
  assert.deepEqual(a.calls.map((c) => c.at), [5_000, 7_000, 12_000]);

  // The same for the server's own "not before", and for a server without hops.
  for (const [error, wait] of [
    [httpError(429, { error: "Slow down" }, { "Retry-After": "40" }), 40_000],
    [httpError(404, "Cannot POST"), 60_000],
  ] as const) {
    const b = await app();
    b.server.send = async (tap) => (b.calls.length < 2 ? Promise.reject(error) : b.serve(tap));
    await b.hop();
    await b.pass(5_000);
    b.clock.moved = -3_600_000;
    await b.pass(wait - 1);
    assert.equal(b.calls.length, 1);
    await b.pass(1);
    assert.equal(b.calls.length, 2);
    assert.equal(b.engine.getState().taps.length, 0);
  }
});

test("got off by name while a poll already has it: one place of the booking", async () => {
  const list = [ticket(3, { status: "boarded", seats: [3, 4] })];
  const a = await app({ trips: [trip(7, list)] });
  let answer!: (value: unknown) => void;
  a.server.send = () => new Promise((resolve) => (answer = resolve));
  await a.engine.add({ runId: 7, kind: "off", reservationId: 3 });
  await a.pass(5_000);
  const reply = (await a.serve(a.calls[0].tap)) as { load: never };
  a.cache.set(7, { ...trip(7, [ticket(3, { status: "boarded", seats: [3] })]), load: reply.load });
  answer(reply);
  await a.settle();
  assert.deepEqual(a.cache.get(7)!.reservations.map((r) => [r.status, r.seats]), [["boarded", [3]]]);
});

test("the list of trips is read again only when a trip can have ended, not after every person", async () => {
  const a = await app();
  await a.hop();
  await a.pass(5_000);
  assert.deepEqual([a.refreshed, a.runLists], [[7], []]);
  await a.engine.add({ runId: 7, kind: "arrive", fromIndex: 0, toName: "S1" });
  await a.pass(5_000);
  assert.deepEqual(a.runLists, [7]);
  a.server.send = async () => { throw httpError(409, { error: "Ended", code: "RUN_NOT_ACTIVE" }); };
  await a.hop();
  await a.pass(5_000);
  assert.deepEqual(a.runLists, [7, 7]);
});

test("no answer for 12 seconds: the request is stopped, and a late answer changes nothing", async () => {
  const a = await app();
  let late!: (value: unknown) => void;
  let stopped = false;
  a.server.send = (tap, signal) =>
    a.calls.length > 1
      ? a.serve(tap)
      : new Promise((resolve) => {
          late = resolve;
          signal.addEventListener("abort", () => (stopped = true));
        });
  await a.hop();
  await a.pass(5_000 + TAP_TIMEOUT_MS - 1);
  assert.equal(stopped, false);
  await a.pass(1);
  assert.equal(stopped, true);
  assert.equal(a.engine.getState().taps.length, 1, "kept");
  late({ tapId: a.calls[0].tap.tapId, kind: "on", load: { onBoard: 9 } });
  await a.settle();
  assert.equal(a.onBoard(), 1);
  await a.pass(2_000);
  assert.equal(a.calls.length, 2);
  assert.equal(a.engine.getState().taps.length, 0);
});

test("reading the session hangs: also over after 12 seconds, and nothing is sent late", async () => {
  const a = await app();
  let ready!: () => void;
  a.world.readsSession = new Promise((resolve) => (ready = resolve));
  await a.hop();
  await a.pass(5_000 + TAP_TIMEOUT_MS);
  a.world.readsSession = Promise.resolve();
  ready();
  await a.settle();
  assert.equal(a.calls.length, 0);
  await a.pass(2_000);
  assert.equal(a.calls.length, 1);
});

test("a Wi-Fi sign-in page answers everything with 200: the tap is kept", async () => {
  const a = await app();
  a.server.send = async () => "<html>Log in to Wi-Fi</html>";
  await a.hop();
  await a.pass(6_000);
  assert.equal(a.calls.length, 1);
  assert.equal(a.phone.saved().length, 1);
  assert.equal(a.onBoard(), 1);
});

test("the server refuses the session: it is renewed, and the tap stays", async () => {
  const a = await app();
  a.server.send = async (tap) => (a.calls.length === 1 ? Promise.reject(httpError(401)) : a.serve(tap));
  await a.hop();
  await a.pass(5_000);
  assert.equal(a.renewed(), 1);
  assert.equal(a.engine.getState().taps.length, 1);
  await a.pass(2_000);
  assert.equal(a.engine.getState().taps.length, 0);
});

// --- No signal --------------------------------------------------------------------------------------

test("no signal: everything waits, and goes in its own order when it is back, one at a time", async () => {
  const a = await app({ trips: [trip(7, [ticket(3)])] });
  a.world.online = false;
  await a.hop();
  await a.pass(400);
  await a.hop();
  await a.engine.add({ runId: 7, kind: "board", reservationId: 3, name: "Ana", places: 1 });
  await a.engine.add({ runId: 7, kind: "arrive", fromIndex: 0, toName: "S1" });
  await a.pass(1_000);
  await a.hop("off");
  await a.pass(60_000);
  assert.equal(a.calls.length, 0);
  assert.equal(a.onBoard(), 2);
  assert.equal(shownRun(a.engine.getState(), 7, a.cache.get(7)!).currentStopIndex, 1);
  assert.equal(waitingFor(a.engine.getState(), (id) => a.cache.get(id), a.clock.now), 5);

  a.world.online = true;
  a.engine.wake();
  a.engine.wake();
  a.engine.recheck();
  await a.settle();
  assert.deepEqual(a.calls.map((c) => c.tap.kind), ["on", "on", "board", "arrive", "off"]);
  assert.equal(a.mostAtOnce(), 1);
  assert.equal(a.phone.has(), false);
  assert.equal(a.onBoard(), 2);
  assert.deepEqual(a.refreshed, [7], "the list is read once, after the last tap");
});

// --- The app closes ----------------------------------------------------------------------------------

test("the app is closed inside the 5 seconds: the tap is sent on the next open, without Undo", async () => {
  const phone = phoneStorage();
  const first = await app({ phone });
  await first.hop();
  first.engine.stop();
  const { tapId } = phone.saved()[0];

  const second = await app({ phone });
  assert.equal(second.onBoard(), 1);
  assert.equal(await second.engine.undo(7), null, "nobody knows whether the server has it");
  await second.pass(5_000);
  assert.deepEqual(second.calls.map((c) => c.tap.tapId), [tapId]);
  assert.equal(phone.has(), false);
});

test("the app is closed while a tap is on its way: the same tap id on the next open", async () => {
  const phone = phoneStorage();
  const first = await app({ phone });
  first.server.send = () => new Promise(() => undefined);
  await first.hop();
  await first.pass(5_000);
  first.engine.stop();
  const second = await app({ phone });
  await second.pass(5_000);
  assert.equal(second.calls[0].tap.tapId, first.calls[0].tap.tapId);
});

// --- The trip changed meanwhile ------------------------------------------------------------------------

test("the trip ended meanwhile: its taps go with one notice, another trip's taps are sent", async () => {
  const a = await app({ trips: [trip(7), trip(8)] });
  a.world.online = false;
  await a.hop("on", 7);
  await a.engine.add({ runId: 7, kind: "arrive", fromIndex: 0, toName: "S1" });
  await a.hop("on", 8);
  a.server.send = async (tap) =>
    tap.runId === 7 ? Promise.reject(httpError(409, { error: "Ended", code: "RUN_NOT_ACTIVE" })) : a.serve(tap);
  a.world.online = true;
  await a.pass(5_000);
  a.engine.wake();
  await a.settle();
  assert.deepEqual(a.calls.map((c) => c.tap.runId), [7, 8]);
  assert.deepEqual(a.lost(), [["run_ended", 2]]);
  assert.ok(a.refreshed.includes(7));
  // The notice stays over a restart, until the driver taps it away.
  assert.equal((await app({ phone: a.phone })).lost().length, 1);
  a.engine.dismissLost();
  await a.settle();
  assert.equal(a.phone.has(), false);
});

test("'Arrived' refused: the trip is read again; already past the stop is done", async () => {
  const a = await app();
  a.server.send = async (tap) => (tap.kind === "arrive" ? Promise.reject(httpError(409, { error: "Changed" })) : a.serve(tap));
  a.server.read = async () => trip(7, [], { at: 1 });
  await a.engine.add({ runId: 7, kind: "arrive", fromIndex: 0, toName: "S1" });
  await a.hop();
  await a.pass(6_000);
  assert.deepEqual(a.calls.map((c) => c.tap.kind), ["arrive", "on"]);
  assert.deepEqual(a.lost(), []);
});

test("'Arrived' refused and no signal to read the trip: it waits", async () => {
  const a = await app();
  a.server.send = async () => Promise.reject(httpError(409, { error: "Changed" }));
  a.server.read = async () => Promise.reject(noSignal());
  await a.engine.add({ runId: 7, kind: "arrive", fromIndex: 0, toName: "S1" });
  await a.pass(6_000);
  assert.equal(a.engine.getState().taps.length, 1);
  assert.deepEqual(a.lost(), []);
});

// --- A full e-jeep ---------------------------------------------------------------------------------------

const nearlyFull = () => {
  const m = trip(7);
  return { ...m, load: { ...m.load!, onBoard: 28, seated: 19, standing: 9, placesFree: 1, carried: 28 } };
};

test("a full e-jeep: the 30th person is not taken, also with two quick taps", async () => {
  const a = await app({ trips: [nearlyFull()] });
  const release = a.phone.hold();
  const first = a.engine.add({ runId: 7, kind: "on" });
  a.clock.now += 400;
  // The screen still says 28: the first tap is being saved.
  const second = a.engine.add({ runId: 7, kind: "on" });
  release();
  assert.equal((await first).ok, true);
  assert.deepEqual(await second, { ok: false, reason: "full" });
  assert.equal(a.onBoard(), 29);
  await a.hop("off");
  a.clock.now += 400;
  assert.equal((await a.hop()).ok, true, "room again");
});

test("nobody on board: '− 1' does nothing", async () => {
  const a = await app();
  assert.deepEqual(await a.hop("off"), { ok: false, reason: "nobody_on_board" });
  assert.equal(a.phone.has(), false);
});

test("the server says full: that person is told as not counted, and the next taps go", async () => {
  const a = await app({ trips: [nearlyFull()] });
  a.server.send = async (tap) => (tap.kind === "on" ? Promise.reject(httpError(409, { error: "Full", code: "FULL" })) : a.serve(tap));
  await a.hop();
  await a.hop("off");
  await a.pass(6_000);
  assert.deepEqual(a.calls.map((c) => c.tap.kind), ["on", "off"]);
  assert.deepEqual(a.lost(), [["full", 1]]);
  assert.equal(a.onBoard(), 27);
});

test("no signal: the driver reads how many taps are not sent yet, all of them", async () => {
  const a = await app({ trips: [trip(7), trip(8)] });
  const told = () => waitingFor(a.engine.getState(), (id) => a.cache.get(id), a.clock.now);
  a.world.online = false;
  // The phone test of 2026-12-25: three people hop on, then the e-jeep arrives.
  await a.hop();
  await a.pass(1_500);
  await a.hop();
  await a.pass(1_500);
  await a.hop();
  await a.pass(4_000);
  await a.engine.add({ runId: 7, kind: "arrive", fromIndex: 0, toName: "S1" });
  assert.equal(told(), 0);
  await a.pass(4_000);
  assert.equal(told(), 4);
  // The next trip on the screen: the taps of the last one still wait.
  await a.engine.add({ runId: 8, kind: "arrive", fromIndex: 0, toName: "S1" });
  assert.equal(told(), 5);
  a.world.online = true;
  a.engine.wake();
  await a.pass(60_000);
  assert.equal(a.calls.length, 5);
  assert.equal(told(), 0);
});

// --- An old server -----------------------------------------------------------------------------------------

test("old server: hops are counted on the phone, never posted, and hold back nothing", async () => {
  const a = await app({ trips: [trip(7, [ticket(3)], { old: true })] });
  await a.hop();
  await a.engine.add({ runId: 7, kind: "board", reservationId: 3, name: "Ana", places: 1 });
  await a.pass(120_000);
  assert.deepEqual(a.calls.map((c) => c.tap.kind), ["board"]);
  assert.equal(a.onBoard(), 2);
  assert.equal(waitingFor(a.engine.getState(), (id) => a.cache.get(id), a.clock.now), 0, "no false 'they will send'");
  assert.equal(await a.engine.flushNow(), true, "nothing left that can be sent");
  assert.equal(a.engine.unsent(), 0);
  // The trip ends: they go without a word.
  const m = a.cache.get(7)!;
  a.cache.set(7, { ...m, run: { ...m.run, status: "completed" } });
  a.engine.recheck();
  await a.settle();
  assert.equal(a.phone.has(), false);
  assert.deepEqual(a.lost(), []);
});

test("the server is updated during a trip: the kept hops are sent by themselves", async () => {
  const a = await app({ trips: [trip(7, [], { old: true })] });
  await a.hop();
  await a.pass(60_000);
  assert.equal(a.calls.length, 0);
  a.cache.set(7, trip(7));
  a.engine.recheck();
  await a.settle();
  assert.equal(a.calls.length, 1);
  assert.equal(a.onBoard(), 1);
});

test("the server is put back to an old one while a hop waits for its answer: the trip is not frozen", async () => {
  const a = await app();
  a.server.send = async () => { throw noSignal(); };
  await a.hop();
  await a.pass(5_000);
  a.cache.set(7, trip(7, [ticket(3, { status: "boarded" })], { old: true }));
  a.engine.recheck();
  await a.settle();
  assert.equal(a.onBoard(), 2);
});

test("no such address, though the trip looked new: the others go on, and hops are tried each minute", async () => {
  const a = await app({ trips: [trip(7, [ticket(3)])] });
  a.server.send = async (tap) => (tap.kind === "on" && a.calls.length < 3 ? Promise.reject(httpError(404, "Cannot POST")) : a.serve(tap));
  await a.hop();
  await a.engine.add({ runId: 7, kind: "board", reservationId: 3, name: "Ana", places: 1 });
  await a.pass(6_000);
  assert.deepEqual(a.calls.map((c) => c.tap.kind), ["on", "board"]);
  assert.equal(a.onBoard(), 2);
  await a.pass(60_000);
  assert.deepEqual(a.calls.map((c) => c.tap.kind), ["on", "board", "on"]);
  assert.equal(a.engine.getState().taps.length, 0);
});

// --- Whose taps ---------------------------------------------------------------------------------------------

test("another account's list is deleted, never sent", async () => {
  const phone = phoneStorage();
  await (await app({ phone })).hop();
  const other = await app({ phone, owner: "d2" });
  other.world.session = "d2";
  await other.pass(60_000);
  assert.equal(other.calls.length, 0);
  assert.equal(phone.has(), false);
  assert.equal(other.onBoard(), 0);
});

test("a lost session keeps the taps for the same driver, and sends nothing meanwhile", async () => {
  const a = await app();
  await a.hop();
  a.world.session = null;
  await a.engine.setOwner(null);
  await a.pass(60_000);
  assert.equal(a.calls.length, 0);
  assert.equal(a.phone.saved().length, 1);
  assert.deepEqual(await a.hop(), { ok: false, reason: "signed_out" });
  a.world.session = "d1";
  await a.engine.setOwner("d1");
  await a.settle();
  assert.equal(a.calls.length, 1);
});

test("never sent with another driver's session", async () => {
  const a = await app();
  a.world.session = "d2";
  await a.hop();
  await a.pass(20_000);
  assert.equal(a.calls.length, 0);
  a.world.session = "d1";
  await a.pass(30_000);
  assert.equal(a.calls.length, 1);
});

test("sign-out during a send: nothing is left, and a late answer brings nothing back", async () => {
  const a = await app();
  let answer!: (value: unknown) => void;
  a.server.send = () => new Promise((resolve) => (answer = resolve));
  await a.hop();
  await a.pass(5_000);
  a.engine.clear();
  answer(await a.serve(a.calls[0].tap));
  await a.pass(60_000);
  assert.equal(a.phone.has(), false);
  assert.equal(a.engine.getState().taps.length, 0);
  assert.equal(a.cache.get(7)!.load!.onBoard, 0);
  // The same driver signs in again: the list works.
  await a.engine.setOwner("d1");
  a.server.send = a.serve;
  assert.equal((await a.hop()).ok, true);
  await a.pass(5_000);
  assert.equal(a.engine.getState().taps.length, 0);
});

test("sign-out while an answer is being written: the list stays deleted", async () => {
  const a = await app();
  let write!: () => void;
  a.world.beforeApply = () => new Promise((resolve) => (write = resolve));
  await a.hop();
  await a.pass(5_000);
  a.engine.clear();
  await a.engine.setOwner("d1");
  write();
  await a.settle();
  assert.equal(a.phone.has(), false);
  assert.deepEqual(a.refreshed, [], "the old tap no longer counts");
  assert.equal((await a.hop()).ok, true);
  assert.equal(a.engine.getState().taps.length, 1);
});

// --- Send now ------------------------------------------------------------------------------------------------

test("flushNow: sends without the 5 seconds and says when all is saved", async () => {
  const a = await app();
  assert.equal(await a.engine.flushNow(), true, "nothing waiting");
  await a.hop();
  await a.pass(400);
  await a.hop();
  assert.equal(await a.engine.flushNow(), true);
  assert.equal(a.calls.length, 2);
  assert.equal(a.mostAtOnce(), 1);
});

test("flushNow: no without signal, at once when a request fails, and after 12 seconds", async () => {
  const a = await app();
  await a.hop();
  a.world.online = false;
  assert.equal(await a.engine.flushNow(), false);
  a.world.online = true;
  a.server.send = async () => Promise.reject(noSignal());
  assert.equal(await a.engine.flushNow(), false);

  a.server.send = async () => Promise.reject(httpError(503));
  let done: boolean | null = null;
  void a.engine.flushNow().then((ok) => (done = ok));
  await a.pass(TAP_TIMEOUT_MS - 1);
  assert.equal(done, null, "a busy server may still answer");
  await a.pass(1);
  assert.equal(done, false);
  assert.equal(a.engine.unsent(), 1);
  assert.equal(a.phone.saved().length, 1);
});

test("flushNow: the next tap after it waits its 5 seconds again", async () => {
  const a = await app();
  await a.hop();
  await a.engine.flushNow();
  await a.pass(1_000);
  await a.hop();
  await a.pass(4_000);
  assert.equal(a.calls.length, 1);
  await a.pass(1_000);
  assert.equal(a.calls.length, 2);
});

test("a locked phone, and the first try fails: every new position asks again, but the wait after a failed try stays", async () => {
  const a = await app();
  a.server.send = async () => Promise.reject(noSignal());
  await a.hop();
  // No timer comes: only the clock moves, and a position every 0.9 s.
  a.clock.now += 5_000;
  assert.equal(await a.engine.flushNow(), false);
  a.server.send = a.serve;
  const at: number[] = [];
  for (let i = 0; i < 4; i++) {
    a.clock.now += 900;
    a.engine.recheck();
    await a.settle();
    at.push(a.calls.length);
  }
  assert.deepEqual(at, [1, 1, 2, 2], "asked again after 2 seconds, not at every position");
  assert.equal(a.engine.unsent(), 0);
  // A tap of the last 5 seconds keeps its time for "Undo".
  await a.hop();
  a.clock.now += 4_000;
  a.engine.recheck();
  await a.settle();
  assert.equal(a.calls.length, 2);
  a.clock.now += 1_000;
  a.engine.recheck();
  await a.settle();
  assert.equal(a.calls.length, 3);
});

// --- Wiring ----------------------------------------------------------------------------------------------------

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("wiring: the right requests, as the driver whose taps they are", () => {
  const lib = read("./run-taps.ts");
  assert.match(lib, /recordFixedLoopHop\(tap\.runId, \{ tapId: tap\.tapId, kind: tap\.kind/);
  assert.match(lib, /checkInFixedLoopReservation\(tap\.reservationId, \{ action: tap\.kind \}/);
  // R12: whoever is on board stays there until "− 1 got off".
  assert.match(lib, /action: "next_stop", expectedStopIndex: tap\.fromIndex, keepBoarded: true/);
  assert.match(lib, /authorization: `Bearer \$\{token\}`/);
  // All of them, and the question about the trip, are answered behind the lock screen too (lib/background-fetch.test.ts).
  assert.match(lib, /const as = [^;]*backgroundTimeoutMs: TAP_TIMEOUT_MS,\s*\}\);/);
  assert.match(lib, /const options = as\(token, signal\);/);
  assert.equal(lib.match(/(recordFixedLoopHop|checkInFixedLoopReservation|controlFixedLoopRun)\([\s\S]*?\boptions,?\s*\);/g)?.length, 4);
  assert.match(lib, /getDriverManifest\(runId, as\(token, signal\)\)/);
  // What the answers do to the trips in memory: lib/run-taps-cache.test.ts.
  assert.match(lib, /tripCache\(queryClient\)/);
  // Waits run on the phone's running clock, never on its date.
  assert.match(lib, /uptime: \(\) => performance\.now\(\)/);
  // Leaving the app stops its timers: the taps of the last 5 seconds do not wait for theirs.
  assert.match(lib, /if \(state === "active"\) engine\.wake\(\);\s*else if \(state === "background"\) void engine\.flushNow\(\);/);
  // And a try that failed there is made again with the next position, which does not wait for it.
  assert.match(lib, /export const recheckRunTaps = engine\.recheck;/);
  assert.match(read("./location-task.ts"), /if \(!token\) \{[\s\S]*?\n    \}\n[^;]*\n    recheckRunTaps\(\);\n\s*await sendLivePosition\(latest\);/);
  // The C-trike app has no e-jeep trips.
  assert.match(lib, /if \(APP_VARIANT !== "ejeep"\) return \(\) => undefined;/);
});

test("wiring: one sender for the whole app, for the signed-in driver, also woken by the signal", () => {
  const auth = read("../contexts/AuthContext.tsx");
  assert.match(auth, /useEffect\(\(\) => startRunTaps\(queryClient\), \[queryClient\]\);/);
  assert.match(auth, /setRunTapsOwner\(authed \? \(user\?\.id \?\? null\) : null\)/);
  const network = read("./network.ts");
  assert.match(network, /if \(wasOffline && !next && hasSession\(\)\) \{\n[^}]*wakeRunTaps\(\);/);
  assert.match(network, /getAccessToken\(\)[\s\S]*flushLocationQueue\(\)/);
  const hook = read("../hooks/useRunTaps.ts");
  assert.doesNotMatch(hook, /createTapEngine|startRunTaps/);
});

test("wiring: sign-out sends first, asks about what is left, and only then deletes", () => {
  const auth = read("../contexts/AuthContext.tsx");
  const signOut = auth.slice(auth.indexOf("async signOut("));
  assert.match(signOut, /confirmSignOutWithTaps\(\)\)\) return;[\s\S]*await apiSignOut\(\);[\s\S]*clearRunTaps\(\)/);
  const ask = read("./run-taps-sign-out.ts");
  assert.match(ask, /if \(await flushRunTaps\(\)\) return true;/);
  assert.match(ask, /are not saved yet/);
  // Profile asks before it ends the duty, not after.
  const profile = read("../app/(tabs)/profile.tsx");
  assert.match(profile, /confirmSignOutWithTaps\(\)\)\) return;\s*if \(isOnline\) await goOffline\(\);/);
  // Sending can take 12 seconds: the button shows it, and cannot be pressed twice.
  assert.match(profile, /setSigningOut\(true\);\s*try \{[\s\S]*\} finally \{\s*setSigningOut\(false\);/);
  assert.match(profile, /title="Sign out"[\s\S]{0,200}loading=\{signingOut\}/);
  // A new password ends the session on the server: the taps stay for the same driver.
  const account = read("../app/account.tsx");
  assert.match(account, /Password changed[\s\S]*taps: "keep"[\s\S]*Deactivate account[\s\S]*taps: "delete"/);
});
