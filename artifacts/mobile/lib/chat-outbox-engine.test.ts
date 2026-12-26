import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OUTBOX_STORAGE_KEY,
  OWNER_MISMATCH_PAUSE_MS,
  createOutboxEngine,
  type OutboxStorage,
  type SendBody,
} from "./chat-outbox-engine";
import {
  OUTBOX_STORAGE_VERSION,
  classifyChatError,
  newOutboxItem,
  type ChatMessage,
  type ChatPatch,
  type OutboxItem,
} from "./chat-core";

// --- Harness -------------------------------------------------------------------

const T0 = 1_800_000_000_000;

function token(sub: string): string {
  const payload = Buffer.from(JSON.stringify({ sub })).toString("base64url");
  return `h.${payload}.s`;
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const log: string[] = [];
  let gate: Promise<void> | null = null;
  const storage: OutboxStorage = {
    async getItem(key) {
      if (gate) await gate;
      return data.get(key) ?? null;
    },
    async setItem(key, value) {
      log.push(`set:${key}`);
      data.set(key, value);
    },
    async removeItem(key) {
      log.push(`remove:${key}`);
      data.delete(key);
    },
  };
  return {
    storage,
    data,
    log,
    /** Holds getItem until the returned function is called. */
    holdReads(): () => void {
      let release!: () => void;
      gate = new Promise((r) => (release = r));
      return () => {
        gate = null;
        release();
      };
    },
  };
}

function storedItem(ownerId: string, id: string, tripId = 7): OutboxItem {
  return newOutboxItem({ ownerId, tripId, kind: "text", body: `hi ${id}`, clientMessageId: id, nowMs: T0 - 1000 });
}

function saved(...items: OutboxItem[]): Record<string, string> {
  return { [OUTBOX_STORAGE_KEY]: JSON.stringify({ v: OUTBOX_STORAGE_VERSION, items }) };
}

function serverMessage(tripId: number, body: SendBody, id: number): ChatMessage {
  return {
    id,
    tripId,
    driverId: "d1",
    senderRole: "passenger",
    mine: true,
    kind: body.kind,
    body: body.body,
    quickReplyCode: body.quickReplyCode,
    lat: body.lat,
    lon: body.lon,
    clientMessageId: body.clientMessageId,
    createdAt: new Date(T0).toISOString(),
  };
}

interface HarnessOptions {
  stored?: Record<string, string>;
  session?: string | null;
  online?: boolean;
  failReads?: boolean;
  send?: (tripId: number, body: SendBody) => Promise<ChatMessage>;
  pickingUp?: (tripId: number, driverId: string) => Promise<boolean>;
}

function harness(opts: HarnessOptions = {}) {
  const mem = memoryStorage(opts.stored);
  const state = { session: opts.session === undefined ? "A" : opts.session, online: opts.online ?? true, now: T0 };
  const sends: { tripId: number; body: SendBody; as: string }[] = [];
  const asked: { tripId: number; driverId: string }[] = [];
  const patches: { tripId: number; patch: ChatPatch }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const deleted: string[] = [];
  const sweeps: (readonly string[])[] = [];
  if (opts.failReads) mem.storage.getItem = async () => Promise.reject(new Error("disk"));
  let nextId = 1;
  let nextServerId = 100;
  const engine = createOutboxEngine({
    storage: mem.storage,
    send: async (tripId, body, as) => {
      sends.push({ tripId, body, as });
      if (opts.send) return opts.send(tripId, body);
      return serverMessage(tripId, body, nextServerId++);
    },
    pickingUp: async (tripId, driverId) => {
      asked.push({ tripId, driverId });
      return opts.pickingUp ? opts.pickingUp(tripId, driverId) : true;
    },
    getAccessToken: async () => (state.session ? token(state.session) : null),
    isOnline: () => state.online,
    patchCache: (tripId, patch) => patches.push({ tripId, patch }),
    classify: classifyChatError,
    deleteFile: (uri) => deleted.push(uri),
    sweepFiles: (keep) => sweeps.push(keep),
    newId: () => `00000000-0000-4000-8000-${String(nextId++).padStart(12, "0")}`,
    now: () => state.now,
    setTimer: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      const i = timers.indexOf(h as { fn: () => void; ms: number });
      if (i >= 0) timers.splice(i, 1);
    },
  });
  return { engine, mem, state, sends, asked, patches, timers, deleted, sweeps };
}

/** Lets every pending promise (storage, token, send) settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

// --- C1: the sender restarts whenever it can send -------------------------------

test("load finishes first, then the owner is set: the saved message is sent", async () => {
  const h = harness({ stored: saved(storedItem("A", "aaaaaaaa-0000-4000-8000-000000000001")) });
  h.engine.start();
  await h.engine.load();
  await settle();
  assert.equal(h.sends.length, 0, "nothing is sent before the owner is known");
  assert.equal(h.engine.getItems().length, 1);

  h.engine.setOwner("A"); // queue unchanged: this used to return without kicking
  await settle();
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].body.clientMessageId, "aaaaaaaa-0000-4000-8000-000000000001");
  assert.equal(h.engine.getItems().length, 0);
  await h.engine.flushWrites();
  assert.equal(h.mem.data.has(OUTBOX_STORAGE_KEY), false, "the sent message is no longer saved");
});

test("owner set first, then the load finishes: the saved message is sent", async () => {
  const h = harness({ stored: saved(storedItem("A", "aaaaaaaa-0000-4000-8000-000000000002")) });
  const release = h.mem.holdReads();
  h.engine.start();
  const loading = h.engine.load();
  h.engine.setOwner("A");
  await settle();
  assert.equal(h.sends.length, 0);
  release();
  await loading;
  await settle();
  assert.equal(h.sends.length, 1);
  assert.equal(h.engine.getItems().length, 0);
});

test("owner A, then signed out (null), then A again: the kept message is sent", async () => {
  const h = harness({ online: false });
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  const queued = h.engine.enqueue({ tripId: 7, kind: "text", body: "I'm at the gate" });
  assert.equal(queued.ok, true);

  h.engine.setOwner(null); // involuntary sign-out: kept, not sent
  h.state.session = null;
  h.state.online = true; // came back online while signed out (no event reaches the sender)
  await settle();
  assert.equal(h.sends.length, 0);
  assert.equal(h.engine.getItems().length, 1, "rule 18: kept while signed out");

  h.state.session = "A";
  h.engine.setOwner("A");
  await settle();
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].body.body, "I'm at the gate");
  assert.equal(h.engine.getItems().length, 0);
});

test("owner A, then B: A's messages are dropped and never sent", async () => {
  const h = harness({
    online: false,
    stored: saved(storedItem("A", "aaaaaaaa-0000-4000-8000-000000000003"), storedItem("A", "aaaaaaaa-0000-4000-8000-000000000004", 8)),
  });
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  assert.equal(h.engine.getItems().length, 2);

  h.state.session = "B";
  h.engine.setOwner("B");
  h.state.online = true;
  h.engine.online();
  h.engine.foreground();
  await settle();
  assert.equal(h.sends.length, 0);
  assert.equal(h.engine.getItems().length, 0);
  await h.engine.flushWrites();
  assert.equal(h.mem.data.has(OUTBOX_STORAGE_KEY), false, "A's messages are gone from the device too");
});

test("back online and back in the foreground both restart the sender", async () => {
  const h = harness({ online: false, stored: saved(storedItem("A", "aaaaaaaa-0000-4000-8000-000000000005")) });
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  await settle();
  assert.equal(h.sends.length, 0);

  h.state.online = true;
  h.engine.online();
  await settle();
  assert.equal(h.sends.length, 1);

  h.engine.enqueue({ tripId: 7, kind: "text", body: "second" }); // sent at once
  await settle();
  assert.equal(h.sends.length, 2);

  // A frozen timer: the foreground re-check sends without waiting for it.
  h.state.online = false;
  h.engine.enqueue({ tripId: 7, kind: "text", body: "third" });
  await settle();
  assert.equal(h.sends.length, 2);
  h.state.online = true;
  h.engine.foreground();
  await settle();
  assert.equal(h.sends.length, 3);
});

test("the sender does nothing before start() or after stop()", async () => {
  const h = harness({ stored: saved(storedItem("A", "aaaaaaaa-0000-4000-8000-000000000006")) });
  await h.engine.load();
  h.engine.setOwner("A");
  await settle();
  assert.equal(h.sends.length, 0);
  h.engine.start();
  await settle();
  assert.equal(h.sends.length, 1);

  h.engine.stop();
  h.engine.enqueue({ tripId: 7, kind: "text", body: "later" });
  await settle();
  assert.equal(h.sends.length, 1);
});

// --- Explicit sign-out ----------------------------------------------------------------

test("an explicit clear while the load is still running keeps the outbox empty", async () => {
  const h = harness({ stored: saved(storedItem("A", "aaaaaaaa-0000-4000-8000-000000000007")) });
  const release = h.mem.holdReads();
  h.engine.start();
  const loading = h.engine.load();
  h.engine.clear();
  release();
  await loading;
  await h.engine.flushWrites();
  assert.equal(h.engine.getItems().length, 0, "the stale load must not bring messages back");
  assert.equal(h.mem.data.has(OUTBOX_STORAGE_KEY), false);
  assert.equal(h.mem.log.filter((l) => l.startsWith("set:")).length, 0, "and must not save them again");

  h.engine.setOwner("A");
  await settle();
  assert.equal(h.sends.length, 0);
});

test("an explicit clear during an in-flight send: nothing is re-added or patched", async () => {
  let resolveSend!: (m: ChatMessage) => void;
  const h = harness({ send: () => new Promise((r) => (resolveSend = r)) });
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  h.engine.enqueue({ tripId: 7, kind: "text", body: "hello" });
  await settle();
  assert.equal(h.sends.length, 1);

  h.engine.clear();
  resolveSend(serverMessage(7, h.sends[0].body, 500));
  await settle();
  assert.equal(h.engine.getItems().length, 0);
  assert.equal(h.patches.length, 0, "no cache patch after the user signed out");
});

// --- Send outcomes ----------------------------------------------------------------------

test("a sent message is patched into the chat cache and removed from the outbox", async () => {
  const h = harness();
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  h.engine.enqueue({ tripId: 7, kind: "quick_reply", quickReplyCode: "coming_out" });
  await settle();
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].body.quickReplyCode, "coming_out");
  assert.equal(h.sends[0].body.body, null);
  assert.equal(h.patches.length, 1);
  assert.equal(h.patches[0].tripId, 7);
  assert.equal(h.patches[0].patch.messages?.[0].id, 100);
  assert.equal(h.engine.getItems().length, 0);
});

test("409 CHAT_CLOSED: the cache is marked closed with the reason and the message fails", async () => {
  const h = harness({
    send: async () => {
      throw { status: 409, data: { code: "CHAT_CLOSED", reason: "cancelled", error: "closed" } };
    },
  });
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  h.engine.enqueue({ tripId: 7, kind: "text", body: "hello" });
  await settle();
  assert.equal(h.sends.length, 1, "never retried");
  assert.deepEqual(h.patches, [{ tripId: 7, patch: { closed: { reason: "cancelled", closesAt: null } } }]);
  const [item] = h.engine.getItems();
  assert.equal(item.status, "failed");
  assert.equal(item.failure, "closed");
  await h.engine.flushWrites();
  assert.equal(h.mem.data.has(OUTBOX_STORAGE_KEY), false, "closed messages are not saved");
});

test("a network failure schedules a backoff retry that sends the same clientMessageId", async () => {
  let fail = true;
  const h = harness({
    send: async (tripId, body) => {
      if (fail) throw new TypeError("Network request failed");
      return serverMessage(tripId, body, 9);
    },
  });
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  h.engine.enqueue({ tripId: 7, kind: "text", body: "hello" });
  await settle();
  assert.equal(h.sends.length, 1);
  assert.equal(h.engine.getItems()[0].status, "pending");
  assert.equal(h.timers.length, 1, "one wake-up scheduled");
  assert.ok(h.timers[0].ms >= 250);

  fail = false;
  h.state.now += h.timers[0].ms;
  h.timers[0].fn();
  await settle();
  assert.equal(h.sends.length, 2);
  assert.equal(h.sends[1].body.clientMessageId, h.sends[0].body.clientMessageId);
  assert.equal(h.engine.getItems().length, 0);
});

test("a session for another account pauses the sender instead of sending", async () => {
  const h = harness({ session: "B", stored: saved(storedItem("A", "aaaaaaaa-0000-4000-8000-000000000008")) });
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  await settle();
  assert.equal(h.sends.length, 0);
  assert.equal(h.engine.getItems().length, 1);
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, OWNER_MISMATCH_PAUSE_MS);

  h.state.session = "A"; // the token caught up
  h.state.now += OWNER_MISMATCH_PAUSE_MS;
  h.timers[0].fn();
  await settle();
  assert.equal(h.sends.length, 1);
});

test("only one send is in flight at a time", async () => {
  const pending: ((m: ChatMessage) => void)[] = [];
  const h = harness({ send: () => new Promise((r) => pending.push(r)) });
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  h.engine.enqueue({ tripId: 7, kind: "text", body: "one" });
  h.engine.enqueue({ tripId: 8, kind: "text", body: "two" });
  h.engine.foreground();
  h.engine.online();
  await settle();
  assert.equal(h.sends.length, 1);
  pending[0](serverMessage(7, h.sends[0].body, 1));
  await settle();
  assert.equal(h.sends.length, 2);
  assert.equal(h.sends[1].body.body, "two");
});

// --- Photos ---------------------------------------------------------------------------

const photoInput = (n: number, tripId = 7) => ({ tripId, kind: "photo" as const, fileUri: `file:///p${n}.jpg` });

function storedPhoto(ownerId: string, id: string, over: Partial<OutboxItem> = {}): OutboxItem {
  return {
    ...newOutboxItem({ ownerId, tripId: 7, kind: "photo", fileUri: `file:///${id}.jpg`, clientMessageId: id, nowMs: T0 - 1000 }),
    ...over,
  };
}

async function ready(opts: HarnessOptions = {}) {
  const h = harness(opts);
  h.engine.start();
  await h.engine.load();
  h.engine.setOwner("A");
  await settle();
  return h;
}

/** enqueuePhoto as the chat calls it, with the parts a test does not care about filled in. */
const queuePhoto = (h: Awaited<ReturnType<typeof ready>>, over: Partial<Parameters<typeof h.engine.enqueuePhoto>[0]>) =>
  h.engine.enqueuePhoto({
    tripId: 7,
    width: 1600,
    height: 1200,
    store: async (id) => `file:///${id}.jpg`,
    wanted: () => true,
    ownerId: "A",
    ...over,
  });

test("a text goes out while a slow photo is still uploading; photos go one at a time", async () => {
  const uploads: { body: SendBody; done: (m: ChatMessage) => void }[] = [];
  const h = await ready({
    send: (tripId, body) =>
      body.kind === "photo"
        ? new Promise((done) => uploads.push({ body, done }))
        : Promise.resolve(serverMessage(tripId, body, 500)),
  });
  h.engine.enqueue(photoInput(1));
  h.engine.enqueue(photoInput(2));
  h.engine.enqueue({ tripId: 7, kind: "quick_reply", quickReplyCode: "coming_out" });
  await settle();
  assert.deepEqual(h.sends.map((s) => s.body.kind), ["photo", "quick_reply"]);
  assert.equal(uploads[0]!.body.fileUri, "file:///p1.jpg");
  h.engine.foreground();
  h.engine.online();
  await settle();
  assert.equal(uploads.length, 1, "the second photo waits for the first");

  uploads[0]!.done(serverMessage(7, uploads[0]!.body, 501));
  await settle();
  assert.equal(uploads.length, 2);
  assert.deepEqual(h.deleted, ["file:///p1.jpg"], "a sent photo's file is deleted");
});

test("a photo waiting to be tried again does not delay a text, and goes again with the same id", async () => {
  const h = await ready({
    send: async (tripId, body) => {
      if (body.kind === "photo") throw new TypeError("Network request failed");
      return serverMessage(tripId, body, 1);
    },
  });
  h.engine.enqueue(photoInput(1));
  await settle();
  h.engine.enqueue({ tripId: 7, kind: "text", body: "here" });
  await settle();
  assert.deepEqual(h.sends.map((s) => s.body.kind), ["photo", "text"]);
  assert.equal(h.timers.length, 1);
  assert.equal(h.deleted.length, 0, "the file stays for the next try");
  h.state.now += h.timers[0]!.ms;
  h.timers[0]!.fn();
  await settle();
  assert.equal(h.sends.length, 3);
  assert.equal(h.sends[2]!.body.clientMessageId, h.sends[0]!.body.clientMessageId, "the same id, so never sent twice");
});

test("a photo survives an app restart and is sent with the same id and file", async () => {
  const id = "aaaaaaaa-0000-4000-8000-00000000000a";
  const h = await ready({ stored: saved(storedPhoto("A", id)) });
  assert.equal(h.sends[0]!.body.clientMessageId, id);
  assert.equal(h.sends[0]!.body.fileUri, `file:///${id}.jpg`);
});

test("the file goes when the photo is discarded, echoed by the server, or another user signs in", async () => {
  const h = await ready({ online: false });
  h.engine.enqueue({ ...photoInput(1), clientMessageId: "one" });
  h.engine.enqueue({ ...photoInput(2), clientMessageId: "two" });
  h.engine.enqueue({ ...photoInput(3), clientMessageId: "three" });
  h.engine.discard("one");
  assert.deepEqual(h.deleted, ["file:///p1.jpg"]);
  h.engine.reconcile([{ ...serverMessage(7, { clientMessageId: "two" } as SendBody, 9), kind: "text", body: "x" }]);
  assert.deepEqual(h.deleted, ["file:///p1.jpg", "file:///p2.jpg"]);
  h.engine.setOwner("B");
  assert.deepEqual(h.deleted, ["file:///p1.jpg", "file:///p2.jpg", "file:///p3.jpg"]);
});

test("a photo the closing chat refused keeps its file until it is deleted by hand", async () => {
  const h = await ready({
    send: async () => Promise.reject({ status: 409, data: { code: "CHAT_CLOSED", reason: "expired" } }),
  });
  h.engine.enqueue({ ...photoInput(1), clientMessageId: "one" });
  await settle();
  assert.equal(h.engine.getItems()[0]!.failure, "closed");
  assert.deepEqual(h.deleted, [], "still shown in the chat");
  h.engine.discard("one");
  assert.deepEqual(h.deleted, ["file:///p1.jpg"]);
});

test("signing out deletes every unsent photo, also ones not read from storage yet", async () => {
  const h = await ready({ online: false });
  h.engine.enqueue(photoInput(1));
  h.engine.clear();
  assert.deepEqual(h.deleted, ["file:///p1.jpg"]);
  assert.deepEqual(h.sweeps.at(-1), []);
});

test("after a day an unsent photo and its file go, at start or while the app stays open", async () => {
  const oldId = "aaaaaaaa-0000-4000-8000-00000000000b";
  const h = await ready({ online: false, stored: saved(storedPhoto("A", oldId, { createdAtMs: T0 - 25 * 3_600_000 })) });
  assert.equal(h.engine.getItems().length, 0);
  assert.deepEqual(h.deleted, [`file:///${oldId}.jpg`]);

  h.engine.enqueue(photoInput(1));
  h.state.now += 25 * 3_600_000;
  h.engine.foreground();
  assert.equal(h.engine.getItems().length, 0);
  assert.equal(h.deleted.at(-1), "file:///p1.jpg");
});

test("files nobody waits for are cleared at start; when the list cannot be read, none are", async () => {
  const id = "aaaaaaaa-0000-4000-8000-00000000000c";
  const h = await ready({ online: false, stored: saved(storedPhoto("A", id), storedItem("A", "t")) });
  assert.deepEqual(h.sweeps, [[`file:///${id}.jpg`]]);
  const broken = await ready({ failReads: true });
  assert.deepEqual(broken.sweeps, []);
});

test("the photo limit leaves the text of the same trip alone", async () => {
  const h = await ready({
    send: async (tripId, body) => {
      if (body.kind === "photo") throw { status: 429, data: { code: "CHAT_PHOTO_LIMIT", error: "x" } };
      return serverMessage(tripId, body, 1);
    },
  });
  h.engine.enqueue(photoInput(1));
  h.engine.enqueue({ tripId: 7, kind: "text", body: "ok" });
  await settle();
  const items = h.engine.getItems();
  assert.equal(items.length, 1);
  assert.equal(items[0]!.failure, "photo_limit");
});

test("a photo is sent as the person who took it, also when another account signs in meanwhile", async () => {
  const h = await ready();
  h.engine.enqueue(photoInput(1));
  h.engine.setOwner("B"); // while the token is being read
  await settle();
  for (const s of h.sends) assert.equal(s.as, "A");
  assert.deepEqual(h.deleted, ["file:///p1.jpg"]);
  h.state.session = "B";
  h.engine.enqueue(photoInput(2));
  await settle();
  assert.equal(h.sends.at(-1)!.as, "B");
});

test("a photo is queued with its size and the name its file was stored under", async () => {
  const h = await ready({ online: false });
  assert.ok((await queuePhoto(h, {})).ok);
  const [item] = h.engine.getItems();
  assert.equal(item!.kind, "photo");
  assert.equal(item!.fileUri, `file:///${item!.clientMessageId}.jpg`);
  assert.deepEqual([item!.photoWidth, item!.photoHeight], [1600, 1200]);
  assert.deepEqual(h.deleted, []);
});

test("Cancel while the photo is being saved: nothing is sent and no file stays", async () => {
  const h = await ready();
  let wanted = true;
  let stored!: (uri: string) => void;
  const result = queuePhoto(h, { store: () => new Promise((r) => (stored = r)), wanted: () => wanted });
  wanted = false;
  stored("file:///p1.jpg");
  assert.deepEqual(await result, { ok: false, reason: "not_wanted" });
  await settle();
  assert.equal(h.sends.length, 0);
  assert.equal(h.engine.getItems().length, 0);
  assert.deepEqual(h.deleted, ["file:///p1.jpg"]);

  let copies = 0;
  const late = await queuePhoto(h, { store: async () => (copies++, "x"), wanted: () => false });
  assert.deepEqual(late, { ok: false, reason: "not_wanted" });
  assert.equal(copies, 0, "not even copied");
});

test("a photo made small for one passenger is never queued for the next one on this phone", async () => {
  const h = await ready({ online: false });
  h.engine.clear();
  h.engine.setOwner("B");
  let copies = 0;
  const store = async () => (copies++, "x");
  assert.deepEqual(await queuePhoto(h, { store }), { ok: false, reason: "signed_out" });
  h.engine.setOwner(null);
  assert.deepEqual(await queuePhoto(h, { store, ownerId: null }), { ok: false, reason: "signed_out" });
  assert.equal(copies, 0, "not even copied");
  assert.deepEqual(h.engine.getItems(), []);
});

test("signing out while the photo is being saved: it is not queued, not for the same passenger either", async () => {
  const h = await ready({ online: false });
  let stored!: (uri: string) => void;
  const result = queuePhoto(h, { store: () => new Promise((r) => (stored = r)) });
  h.engine.clear();
  h.engine.setOwner("A");
  stored("file:///p1.jpg");
  assert.deepEqual(await result, { ok: false, reason: "signed_out" });
  assert.equal(h.engine.getItems().length, 0);
  assert.deepEqual(h.deleted, ["file:///p1.jpg"]);
});

test("a photo that cannot be saved, or is one too many, is refused with the reason", async () => {
  const h = await ready({ online: false });
  const full = await queuePhoto(h, { store: async () => Promise.reject(new Error("ENOSPC")) });
  assert.deepEqual(full, { ok: false, reason: "storage" });
  for (const n of [1, 2, 3]) assert.equal(h.engine.enqueue(photoInput(n)).ok, true);
  assert.deepEqual(await queuePhoto(h, { store: async () => "file:///p4.jpg" }), { ok: false, reason: "photos_full" });
  assert.deepEqual(h.deleted, ["file:///p4.jpg"]);
  h.engine.clear();
  assert.deepEqual(await queuePhoto(h, {}), { ok: false, reason: "signed_out" });
});

// --- A message for one driver, before the ride starts -----------------------------------

const NOTE_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const forDriver = { tripId: 7, kind: "text" as const, body: "Beside the blue store", clientMessageId: NOTE_ID, onlyDriverId: "d1" };

test("a message for one driver goes with its given id, after a look at who has the ride", async () => {
  const h = await ready();
  assert.deepEqual(h.engine.enqueue(forDriver), { ok: true, clientMessageId: NOTE_ID });
  await settle();
  assert.deepEqual(h.asked, [{ tripId: 7, driverId: "d1" }]);
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0]!.body.clientMessageId, NOTE_ID);
  assert.equal(h.sends[0]!.body.body, "Beside the blue store");
  assert.equal("onlyDriverId" in h.sends[0]!.body, false, "the server is not told");
  // What the passenger writes in the chat goes without that question.
  h.engine.enqueue({ tripId: 7, kind: "text", body: "hello" });
  await settle();
  assert.equal(h.sends.length, 2);
  assert.equal(h.asked.length, 1);
});

test("once the ride started or is another driver's, it leaves the queue unsent, also after a restart", async () => {
  const h = await ready({ online: false });
  h.engine.enqueue(forDriver);
  await h.engine.flushWrites();
  const again = await ready({ stored: Object.fromEntries(h.mem.data), pickingUp: async () => false });
  assert.deepEqual(again.asked, [{ tripId: 7, driverId: "d1" }]);
  assert.equal(again.sends.length, 0);
  assert.equal(again.engine.getItems().length, 0);
  await again.engine.flushWrites();
  assert.equal(again.mem.data.has(OUTBOX_STORAGE_KEY), false);
});

test("nobody can say who has the ride: it waits like a message that did not get through", async () => {
  let signal = false;
  const h = await ready({
    pickingUp: async () => {
      if (!signal) throw new TypeError("Network request failed");
      return true;
    },
  });
  h.engine.enqueue(forDriver);
  await settle();
  assert.equal(h.sends.length, 0);
  assert.equal(h.engine.getItems()[0]!.attempts, 1);
  assert.equal(h.timers.length, 1);
  signal = true;
  h.state.now += h.timers[0]!.ms;
  h.timers[0]!.fn();
  await settle();
  assert.equal(h.sends[0]!.body.clientMessageId, NOTE_ID);
  assert.equal(h.engine.getItems().length, 0);
});

test("taken back, or signed out, while that question is out: not sent", async () => {
  for (const stop of ["discard", "clear"] as const) {
    let answer!: (yes: boolean) => void;
    const h = await ready({ pickingUp: () => new Promise((r) => (answer = r)) });
    h.engine.enqueue(forDriver);
    await settle();
    if (stop === "discard") h.engine.discard(NOTE_ID);
    else h.engine.clear();
    answer(true);
    await settle();
    assert.equal(h.sends.length, 0, stop);
    assert.equal(h.engine.getItems().length, 0, stop);
  }
});

test("trying again a message that did not give up writes and draws nothing", async () => {
  const h = await ready({ online: false });
  h.engine.enqueue({ ...forDriver, onlyDriverId: undefined });
  await h.engine.flushWrites();
  const writes = h.mem.log.length;
  let draws = 0;
  h.engine.subscribe(() => draws++);
  h.engine.retry(NOTE_ID);
  h.engine.retry("no such message");
  await h.engine.flushWrites();
  assert.equal(h.mem.log.length, writes);
  assert.equal(draws, 0);
});
