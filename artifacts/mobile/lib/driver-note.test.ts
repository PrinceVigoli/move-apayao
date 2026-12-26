import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanNote,
  createDriverNote,
  DRIVER_NOTE_KEY,
  DRIVER_NOTE_MAX,
  noteDriver,
  notePollMs,
  rideHasStarted,
  type DriverNote,
  type NoteTrip,
} from "./driver-note";

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;

const trip = (over: Partial<NoteTrip> = {}): NoteTrip => ({
  id: 7,
  passengerId: "me",
  status: "requested",
  offerPending: false,
  driverId: null,
  fareConfirm: null,
  cancelStage: null,
  ...over,
});
const accepted = (driverId = "d1", over: Partial<NoteTrip> = {}) => trip({ status: "accepted", driverId, ...over });
const question = (status: "pending" | "kept") => ({
  status,
  estimateFareAmount: 50,
  newFareAmount: 80,
  expiresAt: new Date(T0).toISOString(),
  secondsLeft: 60,
});

// --- The rules ---------------------------------------------------------------------------

test("a note is one paragraph of at most 100 letters", () => {
  assert.equal(cleanNote("  Beside the blue\n\n sari-sari   store "), "Beside the blue sari-sari store");
  assert.equal(cleanNote(" \n "), "");
  assert.equal(DRIVER_NOTE_MAX, 100);
  assert.equal(cleanNote("a".repeat(130)), "a".repeat(100));
  assert.equal([...cleanNote("🛺".repeat(130))].length, 100, "no sign is cut in half");
});

test("the note is for the driver who accepted, until the ride starts, and waits for an open fare question", () => {
  assert.equal(noteDriver(trip()), null);
  assert.equal(noteDriver(trip({ offerPending: true })), null);
  assert.equal(noteDriver(accepted()), "d1");
  assert.equal(noteDriver(trip({ status: "arrived", driverId: "d1" })), "d1");
  assert.equal(noteDriver(accepted("d1", { fareConfirm: question("pending") })), null);
  assert.equal(noteDriver(accepted("d1", { fareConfirm: question("kept") })), "d1");
  for (const status of ["in_progress", "completing", "completed", "cancelled"] as const) {
    assert.equal(noteDriver(trip({ status, driverId: "d1" })), null, status);
  }
  // An old server names the driver who is only asked.
  assert.equal(noteDriver(trip({ status: "matched", driverId: "d1" })), null);
});

test("a ride has started when it is on the road or over, but not when it was cancelled before that", () => {
  const started = (over: Partial<NoteTrip>) => rideHasStarted(trip(over));
  for (const status of ["requested", "matched", "accepted", "arrived", "cancelled"] as const) {
    assert.equal(started({ status, driverId: "d1" }), false, status);
  }
  for (const status of ["in_progress", "completing", "completed"] as const) {
    assert.equal(started({ status, driverId: "d1" }), true, status);
  }
  assert.equal(started({ status: "cancelled", cancelStage: "arrived", driverId: "d1" }), false);
  assert.equal(started({ status: "cancelled", cancelStage: "in_progress", driverId: "d1" }), true);
});

test("the ride is read every 10 s while the note waits, less often once the driver has it, and not after a cancel", () => {
  const note = (done: boolean | null): DriverNote => ({
    ownerId: "me", tripId: 7, text: "x", savedAtMs: T0,
    handover: done === null ? null : { driverId: "d1", messageId: "m1", done },
  });
  assert.equal(notePollMs(note(null), undefined), 10_000);
  assert.equal(notePollMs(note(null), trip()), 10_000);
  assert.equal(notePollMs(note(false), accepted()), 10_000);
  assert.equal(notePollMs(note(true), accepted()), 30_000);
  assert.equal(notePollMs(note(null), trip({ status: "cancelled" })), false);
});

// --- On the phone, and to the driver ---------------------------------------------------------

interface Sent { tripId: number; driverId: string; messageId: string; text: string }

function phone(saved?: string) {
  const data = new Map<string, string>(saved === undefined ? [] : [[DRIVER_NOTE_KEY, saved]]);
  /** What happened, in order: "save …", "remove", "give m1", "take back m1", "again m1". */
  const log: string[] = [];
  const sent: Sent[] = [];
  const state = {
    now: T0, signedIn: true, queue: true, hold: null as Promise<void> | null, holdRead: null as Promise<void> | null,
  };
  let ids = 0;
  const open = () =>
    createDriverNote({
      storage: {
        async getItem(key) {
          const value = data.get(key) ?? null;
          if (state.holdRead) await state.holdRead;
          return value;
        },
        async setItem(key, value) {
          const { note } = JSON.parse(value) as { note: DriverNote };
          log.push(`save ${note.text}${note.handover ? ` ${note.handover.messageId}${note.handover.done ? " done" : ""}` : ""}`);
          data.set(key, value);
        },
        async removeItem(key) {
          log.push("remove");
          data.delete(key);
        },
      },
      async give(message) {
        if (!state.queue) return false;
        log.push(`give ${message.messageId}`);
        sent.push(message);
        if (state.hold) await state.hold;
        return true;
      },
      takeBack: (id) => log.push(`take back ${id}`),
      tryAgain: (id) => log.push(`again ${id}`),
      signedIn: () => state.signedIn,
      newId: () => `m${++ids}`,
      now: () => state.now,
    });
  return { data, log, sent, state, open, read: () => JSON.parse(data.get(DRIVER_NOTE_KEY) ?? "null") as unknown };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};
const MINE = { ownerId: "me", tripId: 7, text: "Beside the blue store" };
const RIDE = { id: 7, passengerId: "me" };
const NEXT_RIDE = { id: 8, passengerId: "me" };

async function withNote(text = MINE.text) {
  const p = phone();
  const note = p.open();
  await note.load();
  note.save(RIDE, text);
  await settle();
  p.log.length = 0;
  return { ...p, note };
}

test("saved: the owner, the ride, the text and when, nothing else", async () => {
  const p = phone();
  const note = p.open();
  assert.equal(note.get(), undefined, "not read yet");
  await note.load();
  assert.equal(note.get(), null);
  note.save(trip(), "  Beside the\nblue store ");
  await settle();
  assert.deepEqual(p.read(), {
    v: 1,
    note: { ownerId: "me", tripId: 7, text: "Beside the blue store", savedAtMs: T0, handover: null },
  });
  // After a restart it is there again.
  const again = p.open();
  await again.load();
  assert.equal(again.get()?.text, "Beside the blue store");
});

test("an empty text takes the note away, and so does the next booking without one", async () => {
  for (const [ride, text] of [[RIDE, "  "], [NEXT_RIDE, ""]] as const) {
    const { note, data } = await withNote();
    note.save(ride, text);
    await settle();
    assert.equal(note.get(), null);
    assert.equal(data.has(DRIVER_NOTE_KEY), false);
  }
  const { note } = await withNote();
  note.save(NEXT_RIDE, "At the gate");
  assert.equal(note.get()?.tripId, 8);
});

test("nothing to take away or to change: nothing is written", async () => {
  const { note, log } = await withNote();
  note.save(RIDE, " Beside the blue store ");
  await settle();
  assert.deepEqual(log, []);
  note.clear();
  note.clear();
  await settle();
  assert.deepEqual(log, ["remove"]);
});

test("a driver accepted: the message's id is on the phone before it goes, and the mark after it", async () => {
  const { note, log, sent, read } = await withNote();
  await note.ride(trip());
  await note.ride(trip({ offerPending: true }));
  await settle();
  assert.deepEqual(log, [], "nobody accepted yet");

  await note.ride(accepted());
  await settle();
  assert.deepEqual(log, ["save Beside the blue store m1", "give m1", "save Beside the blue store m1 done"]);
  assert.deepEqual(sent, [{ tripId: 7, driverId: "d1", messageId: "m1", text: "Beside the blue store" }]);
  assert.deepEqual(read(), {
    v: 1,
    note: { ...MINE, savedAtMs: T0, handover: { driverId: "d1", messageId: "m1", done: true } },
  });
});

test("it goes once: not again with the next answers, nor when two come at the same time", async () => {
  const { note, sent } = await withNote();
  await Promise.all([note.ride(accepted()), note.ride(accepted())]);
  await note.ride(accepted());
  await note.ride(trip({ status: "arrived", driverId: "d1" }));
  await settle();
  assert.equal(sent.length, 1);
});

test("the app died before or after the message went in the queue: the same id goes again", async () => {
  const { note, ...p } = await withNote();
  p.state.hold = new Promise(() => undefined);
  void note.ride(accepted());
  await settle();
  assert.deepEqual(p.sent.map((s) => s.messageId), ["m1"]);

  p.state.hold = null;
  const again = p.open();
  await again.load();
  await again.ride(accepted());
  await settle();
  assert.deepEqual(p.sent.map((s) => s.messageId), ["m1", "m1"]);
  assert.equal(again.get()?.handover?.done, true);
});

test("the queue does not take it now: with the next answer it goes, with the same id", async () => {
  const { note, state, sent } = await withNote();
  state.queue = false;
  await note.ride(accepted());
  assert.equal(note.get()?.handover?.done, false);
  state.queue = true;
  await note.ride(accepted());
  await settle();
  assert.deepEqual(sent.map((s) => s.messageId), ["m1"]);
  assert.equal(note.get()?.handover?.done, true);
});

test("a new fare that is asked holds it back until the passenger keeps the ride", async () => {
  const { note, sent } = await withNote();
  await note.ride(accepted("d1", { fareConfirm: question("pending") }));
  assert.equal(sent.length, 0);
  await note.ride(accepted("d1", { fareConfirm: question("kept") }));
  assert.equal(sent.length, 1);
});

test("another driver who accepts the same ride gets it too, once", async () => {
  const { note, sent } = await withNote();
  await note.ride(accepted("d1"));
  await note.ride(trip());
  await note.ride(accepted("d2"));
  await note.ride(accepted("d2"));
  await settle();
  assert.deepEqual(sent.map((s) => [s.driverId, s.messageId]), [["d1", "m1"], ["d2", "m2"]]);
});

test("the ride started or is over: the note leaves the phone and goes to nobody", async () => {
  for (const status of ["in_progress", "completing", "completed"] as const) {
    const { note, sent, data } = await withNote();
    await note.ride(trip({ status, driverId: "d1" }));
    await settle();
    assert.equal(sent.length, 0, status);
    assert.equal(note.get(), null, status);
    assert.equal(data.has(DRIVER_NOTE_KEY), false, status);
  }
});

test("the ride started before the message got through: that is taken back too", async () => {
  const { note, log } = await withNote();
  await note.ride(accepted());
  await note.ride(trip({ status: "in_progress", driverId: "d1" }));
  await settle();
  assert.deepEqual(log.slice(-2), ["take back m1", "remove"]);
});

test("a ride that was cancelled before it started keeps the note, for Book again", async () => {
  const { note, sent, log } = await withNote();
  await note.ride(trip({ status: "cancelled" }));
  await settle();
  assert.equal(note.get()?.text, "Beside the blue store");
  assert.equal(sent.length, 0);
  assert.deepEqual(log, []);
  await note.ride(trip({ status: "cancelled", cancelStage: "in_progress", driverId: "d1" }));
  assert.equal(note.get(), null);
});

test("another ride, or a ride of somebody else, is not this note's", async () => {
  const { note, sent } = await withNote();
  await note.ride(accepted("d1", { id: 8 }));
  await note.ride(accepted("d1", { passengerId: "you" }));
  await note.ride(trip({ id: 8, status: "completed" }));
  assert.equal(sent.length, 0);
  assert.equal(note.get()?.text, "Beside the blue store");
});

test("after 24 hours it is gone: at the start, back in the app, and with the next answer", async () => {
  const old = await withNote();
  old.state.now = T0 + 24 * HOUR + 1;
  const started = old.open();
  await started.load();
  await settle();
  assert.equal(started.get(), null);
  assert.equal(old.data.has(DRIVER_NOTE_KEY), false);

  const back = await withNote();
  back.state.now = T0 + 24 * HOUR;
  back.note.expire();
  assert.ok(back.note.get());
  back.state.now += 1;
  back.note.expire();
  await settle();
  assert.equal(back.data.has(DRIVER_NOTE_KEY), false);

  const answered = await withNote();
  answered.state.now = T0 + 25 * HOUR;
  await answered.note.ride(accepted());
  assert.equal(answered.sent.length, 0);
  assert.equal(answered.note.get(), null);

  // The phone's clock was a year ahead when it was saved.
  const ahead = await withNote();
  ahead.state.now = T0 - 365 * 24 * HOUR;
  ahead.note.expire();
  assert.equal(ahead.note.get(), null);
});

test("changed for another search: the new words go as a new message, the old one is taken back", async () => {
  const { note, sent, log } = await withNote();
  await note.ride(accepted("d1"));
  await note.ride(trip());
  note.save(RIDE, "At the red gate");
  await settle();
  assert.ok(log.includes("take back m1"));
  assert.equal(note.get()?.handover, null);
  await note.ride(accepted("d1"));
  await settle();
  assert.deepEqual(sent.map((s) => [s.messageId, s.text]), [["m1", "Beside the blue store"], ["m2", "At the red gate"]]);
});

test("changed or taken away while it is being given: the old words do not stay in the queue", async () => {
  for (const text of ["At the red gate", ""]) {
    const { note, log, state } = await withNote();
    let queued!: () => void;
    state.hold = new Promise((r) => (queued = r));
    const giving = note.ride(accepted());
    await settle();
    note.save(RIDE, text);
    queued();
    await giving;
    await settle();
    assert.deepEqual(log.slice(0, 3), ["save Beside the blue store m1", "give m1", "take back m1"], text);
    assert.equal(log.at(-1), text ? "save At the red gate" : "remove", "and it is not marked as given");
    state.hold = null;
    await note.ride(accepted());
    await settle();
    assert.equal(log.at(-1), text ? "save At the red gate m2 done" : "remove");
  }
});

test("changed before it is in the queue: only the new words go", async () => {
  const { note, sent } = await withNote();
  const giving = note.ride(accepted());
  note.save(RIDE, "At the red gate");
  await giving;
  await note.ride(accepted());
  assert.deepEqual(sent.map((s) => s.text), ["At the red gate"]);
});

test("signed out: gone, also when it was still being read or given", async () => {
  const p = await withNote();
  let read!: () => void;
  p.state.holdRead = new Promise((r) => (read = r));
  const starting = p.open();
  const loading = starting.load();
  starting.clear();
  read();
  await loading;
  await settle();
  assert.equal(starting.get(), null);
  assert.equal(p.data.has(DRIVER_NOTE_KEY), false);

  const { note, sent, data } = await withNote();
  const giving = note.ride(accepted());
  note.clear();
  await giving;
  await settle();
  assert.equal(sent.length, 0);
  assert.equal(note.get(), null);
  assert.equal(data.has(DRIVER_NOTE_KEY), false);

  const given = await withNote();
  await given.note.ride(accepted());
  given.note.clear();
  assert.equal(given.log.at(-1), "take back m1");
});

test("a booking that is answered after the sign-out leaves no note on the phone", async () => {
  const { note, state, data } = await withNote();
  state.signedIn = false;
  note.clear();
  note.save(NEXT_RIDE, "At the gate");
  await settle();
  assert.equal(note.get(), null);
  assert.equal(data.has(DRIVER_NOTE_KEY), false);
});

test("a note of a booking that is saved before the old one was read is not overwritten by it", async () => {
  const p = await withNote();
  let read!: () => void;
  p.state.holdRead = new Promise((r) => (read = r));
  const starting = p.open();
  const loading = starting.load();
  starting.save(NEXT_RIDE, "At the gate");
  read();
  await loading;
  assert.equal(starting.get()?.tripId, 8);
});

test("the queue gave up on it, and there is an answer about the ride again: it is tried again", async () => {
  const { note, log } = await withNote();
  await note.ride(accepted());
  assert.equal(log.includes("again m1"), false);
  await note.ride(accepted());
  assert.equal(log.at(-1), "again m1");
});

test("a phone that cannot save still gives the note to the driver", async () => {
  const sent: Sent[] = [];
  const full = async () => Promise.reject(new Error("disk full"));
  const note = createDriverNote({
    storage: { getItem: full, setItem: full, removeItem: full },
    give: async (message) => sent.push(message) > 0,
    takeBack: () => undefined,
    tryAgain: () => undefined,
    signedIn: () => true,
    newId: () => "m1",
    now: () => T0,
  });
  await note.load();
  assert.equal(note.get(), null);
  note.save(RIDE, MINE.text);
  await note.ride(accepted());
  assert.equal(sent.length, 1);
});

test("what is no note on the phone is no note, and goes", async () => {
  const good = { ownerId: "me", tripId: 7, text: "x", savedAtMs: T0, handover: null };
  for (const saved of [
    "{", "4", JSON.stringify({ v: 2, note: good }), JSON.stringify({ v: 1, note: null }),
    JSON.stringify({ v: 1, note: { ...good, ownerId: 5 } }), JSON.stringify({ v: 1, note: { ...good, tripId: "7" } }),
    JSON.stringify({ v: 1, note: { ...good, text: " " } }), JSON.stringify({ v: 1, note: { ...good, savedAtMs: null } }),
  ]) {
    const p = phone(saved);
    const note = p.open();
    await note.load();
    await settle();
    assert.equal(note.get(), null, saved);
    assert.equal(p.data.has(DRIVER_NOTE_KEY), false, saved);
  }
  const p = phone(JSON.stringify({ v: 1, note: { ...good, handover: { driverId: "d1" } } }));
  const note = p.open();
  await note.load();
  assert.deepEqual(note.get(), good, "a broken hand-over starts again");
});

test("who shows the note is told of every change", async () => {
  const { note } = await withNote();
  let told = 0;
  const stop = note.subscribe(() => told++);
  note.save(RIDE, "At the red gate");
  note.clear();
  assert.equal(told, 2);
  stop();
  note.save(RIDE, MINE.text);
  assert.equal(told, 2);
});
