/**
 * The note for the driver and the chat's queue together, against a small
 * server that is only told what it needs. Each has its own tests; here the
 * app dies at every write to the phone in turn, and the signal comes and goes.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { uuidV4 } from "./cancel-reasons";
import { classifyChatError, type ChatMessage } from "./chat-core";
import { createOutboxEngine } from "./chat-outbox-engine";
import { createDriverNote, noteDriver, type NoteTrip } from "./driver-note";

const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
};
const never = () => new Promise<never>(() => undefined);
const token = `x.${Buffer.from(JSON.stringify({ sub: "me" })).toString("base64url")}.x`;

/** A phone and the server. */
function world() {
  const saved = new Map<string, string>();
  const got: { id: string; driverId: string | null | undefined }[] = [];
  /** `diesIn`: the app dies at that write from now on, before it is on the phone. */
  const state = { now: 1_800_000_000_000, signal: true, diesIn: Infinity };
  let ride: NoteTrip = {
    id: 7, passengerId: "me", status: "requested", offerPending: false, driverId: null, fareConfirm: null, cancelStage: null,
  };

  const open = async () => {
    let alive = true;
    const write = async (run: () => void) => {
      if (alive && --state.diesIn === 0) alive = false;
      if (!alive) return never();
      run();
    };
    const ask = async <T>(answer: () => T): Promise<T> => {
      if (!alive) return never();
      if (!state.signal) throw new TypeError("Network request failed");
      return answer();
    };
    const storage = {
      getItem: async (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => write(() => saved.set(key, value)),
      removeItem: (key: string) => write(() => saved.delete(key)),
    };
    const timers = new Set<() => void>();
    const queue = createOutboxEngine<ChatMessage>({
      storage,
      send: (tripId, { clientMessageId: id, body }) =>
        ask(() => {
          // The same id twice is one message.
          if (!got.some((message) => message.id === id)) got.push({ id, driverId: ride.driverId });
          return { id: got.length, tripId, clientMessageId: id, mine: true, kind: "text", body, createdAt: "" } as unknown as ChatMessage;
        }),
      pickingUp: (_tripId, driverId) => ask(() => noteDriver(ride) === driverId),
      getAccessToken: async () => token,
      isOnline: () => true,
      patchCache: () => undefined,
      classify: classifyChatError,
      deleteFile: () => undefined,
      sweepFiles: () => undefined,
      newId: uuidV4,
      now: () => state.now,
      setTimer: (run) => (timers.add(run), run),
      clearTimer: (run) => timers.delete(run as () => void),
    });
    // As lib/driver-note-store.ts does it.
    const note = createDriverNote({
      storage,
      give: async ({ tripId, driverId, messageId, text }) => {
        const queued = queue.enqueue({ tripId, kind: "text", body: text, clientMessageId: messageId, onlyDriverId: driverId });
        if (!queued.ok && queued.reason !== "duplicate") return false;
        await queue.flushWrites();
        return true;
      },
      takeBack: queue.discard,
      tryAgain: queue.retry,
      signedIn: () => true,
      newId: uuidV4,
      now: () => state.now,
    });
    queue.start();
    await queue.load();
    queue.setOwner("me");
    await note.load();
    await settle();
    return {
      note,
      queue,
      alive: () => alive,
      /** A minute goes by: the ride is read, and the queue tries again. */
      async minute() {
        if (alive && state.signal) void note.ride(ride);
        await settle();
        state.now += 61_000;
        for (const run of [...timers]) {
          timers.delete(run);
          run();
        }
        await settle();
      },
    };
  };
  return {
    saved, got, state, open,
    drive: (over: Partial<NoteTrip>) => (ride = { ...ride, ...over }),
    ride: () => ride,
  };
}

test("the app dies at any moment: each driver of the ride gets the note once, and then it is gone", async () => {
  let deaths = 0;
  for (let at = 1; at <= 12; at++) {
    const { saved, got, state, open, drive, ride } = world();
    let app = await open();
    const minutes = async (count: number) => {
      for (let i = 0; i < count; i++) {
        await app.minute();
        if (app.alive()) continue;
        deaths++;
        app = await open();
      }
    };
    app.note.save(ride(), "Beside the blue store");
    await settle();
    state.diesIn = at;
    drive({ status: "accepted", driverId: "d1" });
    await minutes(4);
    drive({ status: "requested", driverId: null });
    await minutes(1);
    drive({ status: "arrived", driverId: "d2" });
    await minutes(4);
    drive({ status: "in_progress" });
    await minutes(2);
    assert.deepEqual(got.map((message) => message.driverId), ["d1", "d2"], `write ${at}`);
    assert.deepEqual([...saved.keys()], [], `write ${at}`);
  }
  assert.ok(deaths >= 9, `it died ${deaths} times`);
});

test("a weak signal: the note goes with the first answer that comes, but not to a ride that started meanwhile", async () => {
  for (const started of [false, true]) {
    const { saved, got, state, open, drive, ride } = world();
    const app = await open();
    app.note.save(ride(), "Beside the blue store");
    void app.note.ride(drive({ status: "accepted", driverId: "d1" }));
    state.signal = false;
    for (let i = 0; i < 12; i++) await app.minute();
    assert.equal(app.queue.getItems()[0]?.failure, "gave_up");
    if (started) drive({ status: "in_progress" });
    state.signal = true;
    await app.minute();
    assert.equal(got.length, started ? 0 : 1);
    assert.equal(app.queue.getItems().length, 0);
    assert.equal(saved.size, started ? 0 : 1);
  }
});
