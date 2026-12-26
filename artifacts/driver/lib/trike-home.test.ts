import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sortTerminalsByDistance } from "../../api-server/src/lib/terminal-queue";
import {
  FARE_MAX,
  QUEUE_POLL_MS,
  TERMINALS_POLL_MS,
  WALK_UP_PASSENGER_COUNTS,
  WALK_UP_POLL_MS,
  createSingleFlight,
  driversInLine,
  formatDistance,
  formatElapsed,
  goOfflineQuestion,
  httpStatus,
  offlineBlockedMessage,
  offerSecondsLeft,
  onlineButtonLine,
  parseFare,
  queueCardState,
  queueDropNotice,
  queueLabel,
  terminalLine,
  terminalsFrom,
  uuidV4,
  walkUpKeyAfter,
  walkUpPollMs,
  walkUpRequestKey,
  type QueueCardInput,
} from "./trike-home";

const terminal = (over: Partial<{ id: number; name: string; distanceM: number | null; insideRadius: boolean; waitingCount: number }> = {}) => ({
  id: 1,
  name: "Luna Terminal",
  distanceM: 40,
  insideRadius: true,
  waitingCount: 2,
  ...over,
});

const base: QueueCardInput = {
  online: true,
  terminals: [terminal()],
  queue: { queue: null },
  walkUpOpen: false,
  hasActiveTrip: false,
};

describe("queueCardState", () => {
  it("is hidden while offline", () => {
    assert.deepEqual(queueCardState({ ...base, online: false }), { kind: "hidden" });
  });

  it("is loading until both the queue and the terminals were fetched this session", () => {
    assert.deepEqual(queueCardState({ ...base, queue: undefined }), { kind: "loading" });
    assert.deepEqual(queueCardState({ ...base, terminals: undefined }), { kind: "loading" });
  });

  it("shows the place when queued, even before the terminal list arrives", () => {
    const state = queueCardState({
      ...base,
      terminals: undefined,
      queue: { queue: { terminal: { id: 1, name: "Luna Terminal" }, place: 2, waitingCount: 5 } },
    });
    assert.deepEqual(state, { kind: "queued", terminalName: "Luna Terminal", place: 2, label: "In queue · #2 of 5" });
  });

  it("enables Join only inside the radius", () => {
    const inside = queueCardState(base);
    assert.equal(inside.kind, "nearest");
    assert.equal(inside.kind === "nearest" && inside.canJoin, true);
    const outside = queueCardState({ ...base, terminals: [terminal({ insideRadius: false, distanceM: 900 })] });
    assert.equal(outside.kind === "nearest" && outside.canJoin, false);
    assert.equal(outside.kind === "nearest" && outside.hint, "Move inside the terminal area to join the queue.");
  });

  it("does not offer Join during a walk-up or an active trip", () => {
    const walkUp = queueCardState({ ...base, walkUpOpen: true });
    assert.equal(walkUp.kind === "nearest" && walkUp.canJoin, false);
    const trip = queueCardState({ ...base, hasActiveTrip: true });
    assert.equal(trip.kind === "nearest" && trip.canJoin, false);
  });

  it("treats an unknown walk-up state as not joinable (rule 16)", () => {
    const unknown = queueCardState({ ...base, walkUpOpen: undefined });
    assert.equal(unknown.kind === "nearest" && unknown.canJoin, false);
  });

  it("uses the first (nearest) terminal and reports none when the list is empty", () => {
    const state = queueCardState({ ...base, terminals: [terminal({ id: 9, name: "Near", distanceM: 10 }), terminal({ id: 3, name: "Far" })] });
    assert.equal(state.kind === "nearest" && state.terminal.id, 9);
    assert.deepEqual(queueCardState({ ...base, terminals: [] }), { kind: "no_terminal" });
  });
});

describe("driversInLine", () => {
  it("counts drivers, not \"waiting\"", () => {
    assert.equal(driversInLine(0), "No drivers in line");
    assert.equal(driversInLine(1), "1 driver in line");
    assert.equal(driversInLine(3), "3 drivers in line");
  });
});

describe("the other terminals", () => {
  const names = (terminals: QueueCardInput["terminals"]) => {
    const card = queueCardState({ ...base, terminals });
    return card.kind === "nearest" ? card.others.map((t) => t.name) : null;
  };
  it("are at most three after the nearest, in the same order", () => {
    const at = (id: number, km: number) => terminal({ id, name: `T${id}`, distanceM: km * 1000 });
    assert.deepEqual(names([at(1, 0.1), at(2, 4), at(3, 9), at(4, 15), at(5, 22)]), ["T2", "T3", "T4"]);
    assert.deepEqual(names([at(1, 0.1), at(2, 4)]), ["T2"]);
    assert.deepEqual(names([at(1, 0.1)]), []);
  });
  it("say how far they are and how many drivers wait there", () => {
    assert.equal(terminalLine(terminal({ distanceM: 4_200, waitingCount: 0 })), "4.2 km · No drivers in line");
    assert.equal(terminalLine(terminal({ distanceM: 640, waitingCount: 1 })), "640 m · 1 driver in line");
    // No distance is made up.
    assert.equal(terminalLine(terminal({ distanceM: null, waitingCount: 2 })), "2 drivers in line");
  });
});

describe("queueLabel", () => {
  it("formats the place and the line length", () => {
    assert.equal(queueLabel(1, 1), "In queue · #1 of 1");
    // Never shows a place beyond the count if the two reads race.
    assert.equal(queueLabel(4, 3), "In queue · #4 of 4");
  });
});

describe("queueDropNotice", () => {
  const queued = { queue: { terminal: { id: 1, name: "Luna Terminal" }, place: 1, waitingCount: 1 } };
  it("notices a place that disappeared without the driver leaving", () => {
    assert.equal(
      queueDropNotice({ prev: queued, next: { queue: null }, intentional: false, hasActiveWork: false }),
      "You're no longer in the queue at Luna Terminal.",
    );
  });
  it("stays quiet for an intentional leave, active work, or no change", () => {
    assert.equal(queueDropNotice({ prev: queued, next: { queue: null }, intentional: true, hasActiveWork: false }), null);
    assert.equal(queueDropNotice({ prev: queued, next: { queue: null }, intentional: false, hasActiveWork: true }), null);
    assert.equal(queueDropNotice({ prev: queued, next: queued, intentional: false, hasActiveWork: false }), null);
    assert.equal(queueDropNotice({ prev: undefined, next: { queue: null }, intentional: false, hasActiveWork: false }), null);
    assert.equal(queueDropNotice({ prev: queued, next: undefined, intentional: false, hasActiveWork: false }), null);
  });
});

describe("formatDistance", () => {
  it("uses metres below 1 km and km above", () => {
    assert.equal(formatDistance(42.4), "42 m");
    assert.equal(formatDistance(999), "999 m");
    assert.equal(formatDistance(1000), "1.0 km");
    assert.equal(formatDistance(12_345), "12.3 km");
    assert.equal(formatDistance(null), "Distance unknown");
  });
});

describe("terminalsFrom", () => {
  const rows = [
    { id: 1, name: "Luna Terminal", lat: 18.3401, lon: 121.3705, radiusM: 60 },
    { id: 2, name: "Pudtol Market", lat: 18.2333, lon: 121.3712, radiusM: 80 },
    { id: 3, name: "Conner Public Market", lat: 17.7889, lon: 121.3001, radiusM: 50 },
    { id: 4, name: "Flora Terminal", lat: 18.2141, lon: 121.4188, radiusM: 60 },
  ].map((row) => ({ ...row, waitingCount: row.id }));
  /** The server's answer to a driver who was at `lat`, `lon` then. */
  const answer = (lat: number, lon: number) => sortTerminalsByDistance(rows, { lat, lon });

  it("says from where the phone is now what the server would say from there", () => {
    const asked = answer(18.3401, 121.3705);
    assert.deepEqual(asked.map((t) => [t.name, t.insideRadius])[0], ["Luna Terminal", true]);
    for (const [lat, lon] of [[18.3401, 121.3705], [18.34055, 121.3705], [18.3408, 121.3705], [18.2339, 121.3712], [18.22, 121.41], [17.79, 121.3]]) {
      assert.deepEqual(terminalsFrom(asked, { lat: lat!, lon: lon! }), answer(lat!, lon!), `${lat}, ${lon}`);
    }
    // Driven on: no longer inside, before the server is asked again.
    const card = (lat: number) => queueCardState({ ...base, terminals: terminalsFrom(asked, { lat, lon: 121.3705 }) });
    const [inside, outside] = [card(18.3405), card(18.3409)];
    assert.equal(inside.kind === "nearest" && inside.canJoin, true);
    assert.equal(outside.kind === "nearest" && outside.canJoin, false);
  });
  it("keeps the server's answer while the phone has no position, and nothing before there is one", () => {
    const asked = answer(18.2141, 121.4188);
    assert.deepEqual(terminalsFrom(asked, null), asked);
    assert.equal(terminalsFrom(undefined, { lat: 18.2, lon: 121.4 }), undefined);
    assert.deepEqual(terminalsFrom([], { lat: 18.2, lon: 121.4 }), []);
  });
});

describe("how often Home asks", () => {
  it("the place in line every 15 s, the terminals every 30 s, the walk-up every 60 s, off duty every 15 s", () => {
    assert.deepEqual([QUEUE_POLL_MS, TERMINALS_POLL_MS, WALK_UP_POLL_MS], [15_000, 30_000, 60_000]);
    assert.equal(walkUpPollMs("success", true), 60_000);
    assert.equal(walkUpPollMs("pending", true), 60_000);
    // After a question that failed: soon again, so "No signal" goes when the signal is back.
    assert.equal(walkUpPollMs("error", true), 15_000);
    // Off duty no other question comes so often: it is the one that finds a dead line.
    for (const status of ["success", "pending", "error"]) assert.equal(walkUpPollMs(status, false), 15_000, status);
  });
});

describe("formatElapsed", () => {
  const start = "2026-12-17T01:00:00.000Z";
  const at = (ms: number) => Date.parse(start) + ms;
  it("formats minutes and seconds, then hours", () => {
    assert.equal(formatElapsed(start, at(0)), "0:00");
    assert.equal(formatElapsed(start, at(65_000)), "1:05");
    assert.equal(formatElapsed(start, at(3_723_000)), "1:02:03");
  });
  it("never goes negative when the device clock is behind", () => {
    assert.equal(formatElapsed(start, at(-5_000)), "0:00");
  });
  it("is blank for an unreadable start", () => {
    assert.equal(formatElapsed("not a date", Date.now()), "--:--");
  });
});

describe("parseFare", () => {
  it("accepts peso amounts, with or without a peso sign and commas", () => {
    assert.deepEqual(parseFare("30"), { ok: true, value: 30 });
    assert.deepEqual(parseFare(" ₱45.50 "), { ok: true, value: 45.5 });
    assert.deepEqual(parseFare("1,200"), { ok: true, value: 1200 });
    assert.deepEqual(parseFare("0"), { ok: true, value: 0 });
    assert.deepEqual(parseFare(String(FARE_MAX)), { ok: true, value: FARE_MAX });
  });
  it("rejects empty, negative, non-numeric, too precise and too large values", () => {
    for (const text of ["", "   ", "-5", "abc", "12abc", "1.234", "1e3", "Infinity", "NaN", String(FARE_MAX + 0.01), "1.2.3"]) {
      const result = parseFare(text);
      assert.equal(result.ok, false, text);
    }
    assert.deepEqual(parseFare(""), { ok: false, error: "Enter the fare you collected." });
    assert.deepEqual(parseFare("20000"), { ok: false, error: "The fare can be at most ₱10,000." });
  });
});

describe("WALK_UP_PASSENGER_COUNTS", () => {
  it("is 1 to 6, as the server allows", () => {
    assert.deepEqual([...WALK_UP_PASSENGER_COUNTS], [1, 2, 3, 4, 5, 6]);
  });
});

describe("offerSecondsLeft", () => {
  const matchedAt = "2026-12-17T01:00:00.000Z";
  const t0 = Date.parse(matchedAt);
  it("counts down from the server's expiry (20 s terminal offer)", () => {
    const offerExpiresAt = new Date(t0 + 20_000).toISOString();
    assert.equal(offerSecondsLeft({ offerExpiresAt, matchedAt }, t0), 20);
    assert.equal(offerSecondsLeft({ offerExpiresAt, matchedAt }, t0 + 12_500), 8);
    assert.equal(offerSecondsLeft({ offerExpiresAt, matchedAt }, t0 + 25_000), 0);
  });
  it("follows a 30 s nearest offer too", () => {
    const offerExpiresAt = new Date(t0 + 30_000).toISOString();
    assert.equal(offerSecondsLeft({ offerExpiresAt, matchedAt }, t0 + 1_000), 29);
  });
  it("shows the longer offers in full with no app change (the server picks the length)", () => {
    const terminal = new Date(t0 + 30_000).toISOString();
    const nearest = new Date(t0 + 45_000).toISOString();
    assert.equal(offerSecondsLeft({ offerExpiresAt: terminal, matchedAt }, t0), 30);
    assert.equal(offerSecondsLeft({ offerExpiresAt: nearest, matchedAt }, t0), 45);
    assert.equal(offerSecondsLeft({ offerExpiresAt: nearest, matchedAt }, t0 + 31_000), 14);
    assert.equal(offerSecondsLeft({ offerExpiresAt: nearest, matchedAt }, t0 - 60_000), 45);
  });
  it("never shows more than the offer's own length when the device clock is behind", () => {
    const offerExpiresAt = new Date(t0 + 20_000).toISOString();
    assert.equal(offerSecondsLeft({ offerExpiresAt, matchedAt }, t0 - 60_000), 20);
  });
  it("falls back to matchedAt + 30 s for an older server without an expiry", () => {
    assert.equal(offerSecondsLeft({ offerExpiresAt: null, matchedAt }, t0 + 10_000), 20);
  });
  it("is 0 with neither field", () => {
    assert.equal(offerSecondsLeft({ offerExpiresAt: null, matchedAt: null }, t0), 0);
  });
});

describe("walk-up clientRequestId lifecycle (rule 6)", () => {
  let n = 0;
  const mint = () => `id-${++n}`;

  it("mints a UUID v4", () => {
    const id = uuidV4();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(uuidV4(), id);
  });

  it("reuses the key for a retry with the same count", () => {
    const first = walkUpRequestKey(null, 2, mint);
    const kept = walkUpKeyAfter(first, "unknown");
    assert.equal(kept, first);
    assert.equal(walkUpRequestKey(kept, 2, mint).id, first.id);
  });

  it("mints a new key when the count changes after an ambiguous failure", () => {
    const first = walkUpRequestKey(null, 2, mint);
    const kept = walkUpKeyAfter(first, "unknown");
    const next = walkUpRequestKey(kept, 3, mint);
    assert.notEqual(next.id, first.id);
    assert.equal(next.passengers, 3);
  });

  it("clears the key after success, a definitive rejection, or Close", () => {
    const key = walkUpRequestKey(null, 1, mint);
    assert.equal(walkUpKeyAfter(key, "success"), null);
    assert.equal(walkUpKeyAfter(key, "rejected"), null);
    assert.equal(walkUpKeyAfter(key, "closed"), null);
    assert.notEqual(walkUpRequestKey(null, 1, mint).id, key.id);
  });

  it("keeps the key on Close while a request is in flight", () => {
    const key = walkUpRequestKey(null, 4, mint);
    assert.equal(walkUpKeyAfter(key, "closed", true), key);
  });
});

describe("httpStatus", () => {
  it("reads an ApiError-like status and is null otherwise", () => {
    assert.equal(httpStatus({ status: 409 }), 409);
    assert.equal(httpStatus(new TypeError("Network request failed")), null);
    assert.equal(httpStatus(null), null);
  });
});

describe("createSingleFlight", () => {
  it("runs one request per key at a time and frees the key afterwards", async () => {
    const flight = createSingleFlight();
    let release!: () => void;
    let calls = 0;
    const first = flight.run("join", () => {
      calls += 1;
      return new Promise<string>((resolve) => {
        release = () => resolve("done");
      });
    });
    assert.equal(flight.isRunning("join"), true);
    const second = flight.run("join", async () => {
      calls += 1;
      return "dup";
    });
    assert.equal(await second, undefined);
    // Another key is independent.
    assert.equal(await flight.run("leave", async () => "left"), "left");
    release();
    assert.equal(await first, "done");
    assert.equal(calls, 1);
    assert.equal(flight.isRunning("join"), false);
    assert.equal(await flight.run("join", async () => "again"), "again");
  });

  it("frees the key when the action throws", async () => {
    const flight = createSingleFlight();
    await assert.rejects(flight.run("finish", async () => {
      throw new Error("boom");
    }));
    assert.equal(flight.isRunning("finish"), false);
  });
});

describe("onlineButtonLine", () => {
  const waiting = { busy: false, on: true, isOnline: true, workOpen: false, locationOff: false, noSignal: false };

  it("says what is happening, or what keeps requests away", () => {
    assert.equal(onlineButtonLine(waiting), "Waiting for ride requests");
    assert.equal(onlineButtonLine({ ...waiting, noSignal: true }), "No signal. Requests can't reach you.");
    assert.equal(onlineButtonLine({ ...waiting, locationOff: true }), "Turn on Location to get requests");
    assert.equal(onlineButtonLine({ ...waiting, workOpen: true }), null);
    assert.equal(onlineButtonLine({ ...waiting, on: false, isOnline: false }), "Start receiving ride requests");
    assert.equal(onlineButtonLine({ ...waiting, busy: true }), "One moment…");
  });

  it("the first that fits is said", () => {
    const all = { busy: true, on: false, isOnline: false, workOpen: true, locationOff: true, noSignal: true };
    assert.equal(onlineButtonLine(all), "One moment…");
    assert.equal(onlineButtonLine({ ...all, busy: false }), "Start receiving ride requests");
    const on = { ...all, busy: false, on: true, isOnline: true };
    assert.equal(onlineButtonLine(on), null);
    assert.equal(onlineButtonLine({ ...on, workOpen: false }), "Turn on Location to get requests");
    assert.equal(onlineButtonLine({ ...on, workOpen: false, locationOff: false }), "No signal. Requests can't reach you.");
  });

  it("after an app start the shift counts as on before it runs: nothing is waiting for requests yet", () => {
    const comingBack = { ...waiting, isOnline: false };
    assert.equal(onlineButtonLine(comingBack), "One moment…");
    // Without signal that can take long.
    assert.equal(onlineButtonLine({ ...comingBack, noSignal: true }), "No signal. Requests can't reach you.");
    assert.equal(onlineButtonLine({ ...comingBack, workOpen: true }), null);
  });
});

describe("goOfflineQuestion", () => {
  const inLine = (place: number) =>
    queueCardState({ ...base, queue: { queue: { terminal: { id: 1, name: "Luna Terminal" }, place, waitingCount: 5 } } });
  const tapped = { asked: true, canEnd: true, request: false, inFront: true, card: inLine(2) };

  it("names the place that would be lost, as it is now", () => {
    assert.equal(goOfflineQuestion(tapped), "You are #2 in line at Luna Terminal. You will lose your place.");
    assert.equal(goOfflineQuestion({ ...tapped, card: inLine(1) }), "You are #1 in line at Luna Terminal. You will lose your place.");
  });

  it("is asked only after a tap, and only in a line", () => {
    assert.equal(goOfflineQuestion({ ...tapped, asked: false }), null);
    const others: QueueCardInput[] = [
      { ...base, online: false },
      { ...base, queue: undefined },
      { ...base, terminals: [] },
      base,
    ];
    for (const other of others) {
      const card = queueCardState(other);
      assert.equal(goOfflineQuestion({ ...tapped, card }), null, card.kind);
    }
  });

  it("goes by itself: a ride request, no way to go offline any more, another page", () => {
    assert.equal(goOfflineQuestion({ ...tapped, request: true }), null);
    assert.equal(goOfflineQuestion({ ...tapped, canEnd: false }), null);
    assert.equal(goOfflineQuestion({ ...tapped, inFront: false }), null);
  });
});

describe("offlineBlockedMessage", () => {
  it("names the walk-up when only a walk-up is open", () => {
    assert.equal(
      offlineBlockedMessage({ trip: false, walkUp: true }),
      "Finish the walk-up trip before going offline.",
    );
  });

  it("keeps the trip wording for a trip, alone or with a walk-up", () => {
    assert.equal(offlineBlockedMessage({ trip: true, walkUp: false }), "Finish your active trip before going offline.");
    assert.equal(offlineBlockedMessage({ trip: true, walkUp: true }), "Finish your active trip before going offline.");
  });
});
