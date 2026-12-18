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
  send?: (tripId: number, body: SendBody) => Promise<ChatMessage>;
}

function harness(opts: HarnessOptions = {}) {
  const mem = memoryStorage(opts.stored);
  const state = { session: opts.session === undefined ? "A" : opts.session, online: opts.online ?? true, now: T0 };
  const sends: { tripId: number; body: SendBody }[] = [];
  const patches: { tripId: number; patch: ChatPatch }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  let nextId = 1;
  let nextServerId = 100;
  const engine = createOutboxEngine({
    storage: mem.storage,
    send: async (tripId, body) => {
      sends.push({ tripId, body });
      if (opts.send) return opts.send(tripId, body);
      return serverMessage(tripId, body, nextServerId++);
    },
    getAccessToken: async () => (state.session ? token(state.session) : null),
    isOnline: () => state.online,
    patchCache: (tripId, patch) => patches.push({ tripId, patch }),
    classify: classifyChatError,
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
  return { engine, mem, state, sends, patches, timers };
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
