import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_SPEAK_MAX_CHARS,
  INITIAL_TYPING_LOCK,
  SPEED_FRESH_MS,
  TYPING_LOCK_KMH,
  TYPING_UNLOCK_HOLD_MS,
  TYPING_UNLOCK_KMH,
  arrivalNotice,
  canTypeWhileMoving,
  chatArrivals,
  chatPushTarget,
  isSpeakable,
  latestSpeedFix,
  nextTypingLock,
  pausedTypingLock,
  recordSpeedFix,
  resetSpeedFixes,
  speedReading,
  type SpeedFix,
  type TypingLockState,
} from "./chat-driving";
import type { ChatMessage } from "./chat-core";

const kmh = (v: number) => v / 3.6;

describe("canTypeWhileMoving", () => {
  it("locks only on a fresh speed above 10 km/h (Part 26)", () => {
    assert.equal(TYPING_LOCK_KMH, 10);
    assert.equal(canTypeWhileMoving(10.1, "fresh"), false);
    assert.equal(canTypeWhileMoving(40, "fresh"), false);
    assert.equal(canTypeWhileMoving(10, "fresh"), true, "exactly 10 is not above 10");
    assert.equal(canTypeWhileMoving(0, "fresh"), true);
  });

  it("an unknown or stale speed does not lock (the rule needs a fresh speed)", () => {
    assert.equal(canTypeWhileMoving(null, "fresh"), true);
    assert.equal(canTypeWhileMoving(50, "stale"), true);
    assert.equal(canTypeWhileMoving(null, "none"), true);
  });
});

describe("speedReading", () => {
  const now = 1_000_000;
  const fix = (over: Partial<SpeedFix> = {}): SpeedFix => ({ speedMps: kmh(20), atMs: now - 1000, accuracyM: 8, ...over });

  it("converts a fresh fix's speed to km/h", () => {
    const r = speedReading(fix(), now);
    assert.equal(r.freshness, "fresh");
    assert.ok(Math.abs((r.speedKmh ?? 0) - 20) < 1e-9);
  });

  it("no fix, an old fix, or one far in the future is not fresh", () => {
    assert.deepEqual(speedReading(null, now), { speedKmh: null, freshness: "none" });
    assert.equal(speedReading(fix({ atMs: now - SPEED_FRESH_MS - 1 }), now).freshness, "stale");
    assert.equal(speedReading(fix({ atMs: now - SPEED_FRESH_MS }), now).freshness, "fresh");
    assert.equal(speedReading(fix({ atMs: now + 60_000 }), now).freshness, "stale");
    assert.equal(speedReading(fix({ atMs: now + 2000 }), now).freshness, "fresh", "small clock skew");
  });

  it("a missing, negative (iOS 'unknown') or non-finite speed is unknown", () => {
    for (const speedMps of [null, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(speedReading(fix({ speedMps }), now).speedKmh, null, String(speedMps));
    }
  });

  it("a very rough fix's speed is not trusted", () => {
    assert.equal(speedReading(fix({ accuracyM: 500 }), now).speedKmh, null);
    assert.ok(speedReading(fix({ accuracyM: null }), now).speedKmh !== null, "unknown accuracy keeps the speed");
  });
});

/** Feeds fixes one second apart and returns the lock after each. */
function drive(
  speeds: (number | null)[],
  opts: { status?: string; start?: TypingLockState; t0?: number; stepMs?: number } = {},
): { locks: boolean[]; state: TypingLockState; t: number } {
  let state = opts.start ?? INITIAL_TYPING_LOCK;
  let t = opts.t0 ?? 1_000_000;
  const step = opts.stepMs ?? 1000;
  const locks: boolean[] = [];
  for (const s of speeds) {
    t += step;
    state = nextTypingLock(state, {
      status: opts.status ?? "in_progress",
      fix: { speedMps: s === null ? null : kmh(s), atMs: t, accuracyM: 10 },
      nowMs: t,
    });
    locks.push(state.locked);
  }
  return { locks, state, t };
}

describe("nextTypingLock", () => {
  it("I1: locks on the first fresh fix above 10 km/h (from the initial state)", () => {
    assert.deepEqual(drive([0, 15, 15, 20]).locks, [false, true, true, true]);
    const s = nextTypingLock(INITIAL_TYPING_LOCK, {
      status: "accepted",
      fix: { speedMps: kmh(40), atMs: 5000, accuracyM: 10 },
      nowMs: 5000,
    });
    assert.equal(s.locked, true);
  });

  it("jitter at a standstill: a lone spike locks briefly (safe side) and lifts after the hold", () => {
    const r = drive([0, 14, 0, 0, 0, 0, 0, 0]);
    assert.equal(r.locks[1], true, "locked on the spike");
    assert.equal(r.locks.at(-1), false, "lifted after the hold");
    assert.deepEqual(drive([0, 2, 9, 1, 3, 5, 0]).locks.some(Boolean), false, "slow wobble never locks");
  });

  it("only in accepted or in_progress (arrived and the post-trip window can type)", () => {
    for (const status of ["accepted", "in_progress"]) assert.equal(drive([20, 20], { status }).state.locked, true, status);
    for (const status of ["arrived", "completed", "cancelled", "matched", ""]) {
      assert.equal(drive([20, 20, 20], { status }).state.locked, false, status);
    }
  });

  it("a status change out of the moving statuses unlocks at once", () => {
    const { state, t } = drive([20, 20]);
    const next = nextTypingLock(state, { status: "arrived", fix: { speedMps: kmh(20), atMs: t + 1000 }, nowMs: t + 1000 });
    assert.equal(next.locked, false);
  });

  it("hysteresis: crawling between 6 and 10 km/h stays locked; it unlocks only after the hold below 6", () => {
    const moving = drive([20, 20]);
    const crawl = drive([9, 8, 7, 9, 8, 7, 9, 8], { start: moving.state, t0: moving.t });
    assert.equal(crawl.locks.every(Boolean), true, "no flicker around the threshold");
    const holdFixes = TYPING_UNLOCK_HOLD_MS / 1000;
    const stop = drive(Array<number>(holdFixes + 1).fill(2), { start: crawl.state, t0: crawl.t });
    assert.deepEqual(stop.locks.slice(0, holdFixes), Array<boolean>(holdFixes).fill(true), "held for the full time");
    assert.equal(stop.locks[holdFixes], false);
    assert.ok(TYPING_UNLOCK_KMH < TYPING_LOCK_KMH);
  });

  it("a speed back above 6 km/h during the hold restarts it", () => {
    const moving = drive([20, 20]);
    const r = drive([2, 2, 2, 8, 2, 2, 2], { start: moving.state, t0: moving.t });
    assert.equal(r.locks.every(Boolean), true);
  });

  it("stop-and-go traffic: brief stops shorter than the hold keep it locked", () => {
    const r = drive([20, 20, 0, 0, 25, 25, 0, 0, 0, 30, 30]);
    assert.deepEqual(r.locks.slice(1), Array<boolean>(10).fill(true));
  });

  it("GPS lost while locked: the speed goes stale, then the lock lifts after the hold", () => {
    const moving = drive([30, 30]);
    let state = moving.state;
    const lastFix = { speedMps: kmh(30), atMs: moving.t, accuracyM: 10 };
    // The same fix re-evaluated by the screen's 1 s timer: never counted twice.
    let t = moving.t;
    const locks: boolean[] = [];
    for (let i = 0; i < 20; i++) {
      t += 1000;
      state = nextTypingLock(state, { status: "in_progress", fix: lastFix, nowMs: t });
      locks.push(state.locked);
    }
    const staleAt = SPEED_FRESH_MS / 1000; // first evaluation past fresh
    const unlockAt = locks.indexOf(false);
    assert.ok(unlockAt >= staleAt + TYPING_UNLOCK_HOLD_MS / 1000 - 1, `unlocked at ${unlockAt}`);
    assert.ok(unlockAt <= staleAt + TYPING_UNLOCK_HOLD_MS / 1000 + 1, `unlocked at ${unlockAt}`);
  });

  it("re-evaluating the same fast fix keeps it locked while that fix is fresh", () => {
    let state = INITIAL_TYPING_LOCK;
    const fix = { speedMps: kmh(25), atMs: 5000 };
    for (let n = 0; n < 5; n++) state = nextTypingLock(state, { status: "accepted", fix, nowMs: 5000 + n * 1000 });
    assert.equal(state.locked, true);
  });

  it("unknown speed on fresh fixes counts as slow (lock lifts after the hold, never locks)", () => {
    assert.equal(drive([null, null, null]).state.locked, false);
    const moving = drive([20, 20]);
    const r = drive(Array<null>(TYPING_UNLOCK_HOLD_MS / 1000 + 1).fill(null), { start: moving.state, t0: moving.t });
    assert.equal(r.state.locked, false);
  });

  it("no fix at all never locks", () => {
    const s = nextTypingLock(INITIAL_TYPING_LOCK, { status: "in_progress", fix: null, nowMs: 1 });
    assert.equal(s.locked, false);
  });
});

describe("typing lock: seeding and resuming (review I1)", () => {
  it("a fresh fix recorded by another screen locks the chat on its first step", () => {
    resetSpeedFixes();
    const t = 2_000_000;
    recordSpeedFix({ speedMps: kmh(35), atMs: t - 3000, accuracyM: 6 }); // the navigation screen's watch
    const s = nextTypingLock(INITIAL_TYPING_LOCK, { status: "in_progress", fix: latestSpeedFix(), nowMs: t });
    assert.equal(s.locked, true);
  });

  it("a recorded fix older than 10 s does not lock (fail-open on a stale speed)", () => {
    resetSpeedFixes();
    const t = 2_000_000;
    recordSpeedFix({ speedMps: kmh(35), atMs: t - SPEED_FRESH_MS - 1 });
    assert.equal(nextTypingLock(INITIAL_TYPING_LOCK, { status: "in_progress", fix: latestSpeedFix(), nowMs: t }).locked, false);
  });

  it("the store keeps the newest fix, whichever screen recorded it", () => {
    resetSpeedFixes();
    recordSpeedFix({ speedMps: 1, atMs: 2000 });
    recordSpeedFix({ speedMps: 9, atMs: 1000 });
    recordSpeedFix(null);
    recordSpeedFix({ speedMps: 9, atMs: Number.NaN });
    assert.equal(latestSpeedFix()?.atMs, 2000);
    recordSpeedFix({ speedMps: 3, atMs: 3000 });
    assert.equal(latestSpeedFix()?.speedMps, 3);
    resetSpeedFixes();
    assert.equal(latestSpeedFix(), null);
  });

  it("a brief visibility loss keeps the lock; coming back while moving is locked with no gap", () => {
    const moving = drive([30, 30]);
    const paused = pausedTypingLock(moving.state, "in_progress");
    assert.equal(paused.locked, true);
    // Back 3 s later; the newest fix (from the store) is still fresh and fast.
    const back = nextTypingLock(paused, {
      status: "in_progress",
      fix: { speedMps: kmh(30), atMs: moving.t + 2000 },
      nowMs: moving.t + 3000,
    });
    assert.equal(back.locked, true);
  });

  it("after a long pause the kept lock expires through staleness plus the hold, not at once", () => {
    const moving = drive([30, 30]);
    const paused = pausedTypingLock(moving.state, "accepted");
    const lastFix = { speedMps: kmh(30), atMs: moving.t };
    const t = moving.t + 60_000;
    const first = nextTypingLock(paused, { status: "accepted", fix: lastFix, nowMs: t });
    assert.equal(first.locked, true, "still locked on the first stale step");
    const later = nextTypingLock(first, { status: "accepted", fix: lastFix, nowMs: t + TYPING_UNLOCK_HOLD_MS });
    assert.equal(later.locked, false);
  });

  it("a status that no longer locks resets the kept state", () => {
    const moving = drive([30, 30]);
    assert.deepEqual(pausedTypingLock(moving.state, "arrived"), INITIAL_TYPING_LOCK);
    assert.deepEqual(pausedTypingLock(moving.state, null), INITIAL_TYPING_LOCK);
  });
});

function msg(id: number, over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    tripId: 7,
    driverId: "driver-1",
    senderRole: "passenger",
    mine: false,
    kind: "text",
    body: `m${id}`,
    quickReplyCode: null,
    lat: null,
    lon: null,
    clientMessageId: null,
    createdAt: "2026-12-17T00:00:00Z",
    ...over,
  };
}

describe("chatArrivals", () => {
  it("the first snapshot sets the pointer and reports nothing (history is not announced)", () => {
    const r = chatArrivals(null, [msg(1), msg(2), msg(3, { mine: true })]);
    assert.deepEqual(r, { pointer: 2, arrivals: [] });
    assert.deepEqual(chatArrivals(null, []), { pointer: 0, arrivals: [] });
  });

  it("reports the passenger's new messages once, oldest first", () => {
    const first = chatArrivals(2, [msg(1), msg(2), msg(5), msg(4), msg(6, { mine: true })]);
    assert.deepEqual(first.arrivals.map((m) => m.id), [4, 5]);
    assert.equal(first.pointer, 5);
    assert.deepEqual(chatArrivals(first.pointer, [msg(4), msg(5)]).arrivals, [], "never twice");
  });

  it("removed messages and my own are never arrivals", () => {
    const r = chatArrivals(0, [msg(1, { kind: "deleted", body: null }), msg(2, { mine: true })]);
    assert.deepEqual(r.arrivals, []);
  });

  it("an older page loaded later is not an arrival", () => {
    assert.deepEqual(chatArrivals(10, [msg(3), msg(4)]).arrivals, []);
  });
});

describe("arrivalNotice and speech", () => {
  it("one quick reply: banner, announcement and the spec's spoken line", () => {
    const n = arrivalNotice([msg(1, { kind: "quick_reply", body: "x", quickReplyCode: "coming_out" })]);
    assert.deepEqual(n, {
      banner: "Passenger: I'm coming out now",
      announcement: "Passenger says: I'm coming out now",
      speech: "Passenger says: I'm coming out now",
    });
  });

  it("a short text is spoken; a long one, a link or a location is shown but not spoken", () => {
    assert.equal(arrivalNotice([msg(1, { body: "Blue gate po" })])?.speech, "Passenger says: Blue gate po");
    const long = "x".repeat(CHAT_SPEAK_MAX_CHARS + 1);
    assert.equal(arrivalNotice([msg(1, { body: long })])?.speech, null);
    assert.equal(arrivalNotice([msg(1, { body: "see https://maps.app/x" })])?.speech, null);
    const loc = arrivalNotice([msg(1, { kind: "location", body: null, lat: 18, lon: 121.2 })]);
    assert.equal(loc?.speech, null);
    assert.equal(loc?.banner, "Passenger shared their location");
  });

  it("a photo is announced as a photo, never with the sentence for old apps", () => {
    const m = msg(1, { body: "Sent a photo. Update the app to see it.", photo: { width: 4, height: 3 } });
    assert.deepEqual(arrivalNotice([m]), {
      banner: "Passenger sent a photo",
      announcement: "Passenger sent a photo",
      speech: "Passenger sent a photo",
    });
    assert.equal(isSpeakable(m), false);
  });

  it("a burst (backfill after a reconnect) is one summary, never a storm", () => {
    const n = arrivalNotice([msg(1), msg(2), msg(3)]);
    assert.deepEqual(n, {
      banner: "3 new messages from your passenger",
      announcement: "3 new messages from your passenger",
      speech: "3 new messages from your passenger",
    });
    assert.equal(arrivalNotice([]), null);
  });

  it("isSpeakable: quick replies and short plain texts only", () => {
    assert.equal(isSpeakable(msg(1, { kind: "quick_reply", quickReplyCode: "where_are_you" })), true);
    assert.equal(isSpeakable(msg(1, { body: "x".repeat(CHAT_SPEAK_MAX_CHARS) })), true);
    assert.equal(isSpeakable(msg(1, { body: "   " })), false);
    assert.equal(isSpeakable(msg(1, { kind: "deleted", body: null })), false);
  });

  it("the banner collapses whitespace so a multi-line text stays one line", () => {
    assert.equal(arrivalNotice([msg(1, { body: "at the\n\nblue   gate" })])?.banner, "Passenger: at the blue gate");
  });
});

describe("chatPushTarget (rule 16: the trip is fetched and checked first)", () => {
  const trip = (over: Partial<{ driverId: string | null; status: string }> = {}) => ({
    driverId: "me",
    status: "in_progress",
    ...over,
  });

  it("my trip with a chat: opens the chat", () => {
    for (const status of ["accepted", "arrived", "in_progress", "completed", "cancelled"]) {
      assert.deepEqual(
        chatPushTarget({ variant: "trike", tripId: 12, trip: trip({ status }), myUserId: "me" }),
        { kind: "chat", route: "/trip/12/chat" },
        status,
      );
    }
  });

  it("my trip without a chat yet (offer stage): opens the trip", () => {
    assert.deepEqual(chatPushTarget({ variant: "trike", tripId: 12, trip: trip({ status: "matched" }), myUserId: "me" }), {
      kind: "trip",
      route: "/trip/12",
    });
  });

  it("another driver's trip (rematched away) or no signed-in user: opens nothing", () => {
    assert.deepEqual(chatPushTarget({ variant: "trike", tripId: 12, trip: trip({ driverId: "other" }), myUserId: "me" }), {
      kind: "not_yours",
    });
    assert.deepEqual(chatPushTarget({ variant: "trike", tripId: 12, trip: trip({ driverId: null }), myUserId: "me" }), {
      kind: "not_yours",
    });
    assert.deepEqual(chatPushTarget({ variant: "trike", tripId: 12, trip: trip(), myUserId: null }), { kind: "not_yours" });
  });

  it("the trip couldn't be fetched (offline): the trip screen, which loads it itself", () => {
    assert.deepEqual(chatPushTarget({ variant: "trike", tripId: 12, trip: null, myUserId: "me" }), {
      kind: "trip",
      route: "/trip/12",
    });
  });

  it("the E-Jeep app never opens a chat", () => {
    assert.deepEqual(chatPushTarget({ variant: "ejeep", tripId: 12, trip: trip(), myUserId: "me" }), { kind: "ignore" });
  });
});
