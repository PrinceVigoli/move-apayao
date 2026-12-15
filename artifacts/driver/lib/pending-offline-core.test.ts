import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PENDING_OFFLINE_KEY,
  createPendingOffline,
  isRetryableOfflineError,
  offlineRetryDelayMs,
} from "./pending-offline-core";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => void data.set(k, v),
    removeItem: async (k: string) => void data.delete(k),
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const networkError = () => Object.assign(new TypeError("Network request failed"));

describe("pending go-offline", () => {
  it("is sent, then forgotten, once it succeeds", async () => {
    const storage = memoryStorage();
    let sends = 0;
    const pending = createPendingOffline({ storage, getOwnerId: async () => "u1", send: async () => void sends++ });
    await pending.mark();
    assert.equal(await pending.isPending(), true);
    assert.equal(await pending.sync(), true);
    assert.equal(sends, 1);
    assert.equal(await pending.isPending(), false);
    // Nothing pending: no request.
    assert.equal(await pending.sync(), true);
    assert.equal(sends, 1);
  });

  it("stays pending without signal, and is retried until it succeeds", async () => {
    const storage = memoryStorage();
    let online = false;
    let sends = 0;
    const pending = createPendingOffline({
      storage,
      getOwnerId: async () => "u1",
      send: async () => {
        sends++;
        if (!online) throw networkError();
      },
    });
    await pending.mark();
    assert.equal(await pending.sync(), false);
    assert.equal(await pending.sync(), false);
    assert.equal(await pending.isPending(), true);
    online = true;
    assert.equal(await pending.sync(), true);
    assert.equal(sends, 3);
    assert.equal(await pending.isPending(), false);
  });

  it("shares one request between concurrent syncs (single flight)", async () => {
    const storage = memoryStorage();
    const gate = deferred();
    let sends = 0;
    const pending = createPendingOffline({
      storage,
      getOwnerId: async () => "u1",
      send: async () => {
        sends++;
        await gate.promise;
      },
    });
    await pending.mark();
    const a = pending.sync();
    const b = pending.sync();
    gate.resolve();
    assert.deepEqual(await Promise.all([a, b]), [true, true]);
    assert.equal(sends, 1);
  });

  it("going online cancels the pending send and waits for one in flight", async () => {
    const storage = memoryStorage();
    const gate = deferred();
    const order: string[] = [];
    const pending = createPendingOffline({
      storage,
      getOwnerId: async () => "u1",
      send: async () => {
        order.push("offline-sent");
        await gate.promise;
        order.push("offline-answered");
      },
    });
    await pending.mark();
    const syncing = pending.sync();
    await new Promise((r) => setImmediate(r));
    const cancelled = pending.cancel().then(() => order.push("cancel-done"));
    gate.resolve();
    await Promise.all([syncing, cancelled]);
    // The go-online request is only sent after the old offline one was answered.
    assert.deepEqual(order, ["offline-sent", "offline-answered", "cancel-done"]);
    assert.equal(await pending.isPending(), false);
    assert.equal(await pending.sync(), true);
  });

  it("a newer go-offline made during a send is not lost", async () => {
    const storage = memoryStorage();
    const gate = deferred();
    let sends = 0;
    const pending = createPendingOffline({
      storage,
      getOwnerId: async () => "u1",
      send: async () => {
        sends++;
        if (sends === 1) await gate.promise;
      },
    });
    await pending.mark();
    const first = pending.sync();
    await new Promise((r) => setImmediate(r));
    // Overwrite the stored mark while the first send is in flight.
    storage.data.set(PENDING_OFFLINE_KEY, JSON.stringify({ ownerId: "u1", markedAt: "later" }));
    gate.resolve();
    assert.equal(await first, false);
    assert.equal(await pending.isPending(), true);
    assert.equal(await pending.sync(), true);
    assert.equal(sends, 2);
  });

  it("is never sent for a different account", async () => {
    const storage = memoryStorage();
    let owner: string | null = "u1";
    let sends = 0;
    const pending = createPendingOffline({ storage, getOwnerId: async () => owner, send: async () => void sends++ });
    await pending.mark();
    owner = "u2";
    assert.equal(await pending.sync(), true);
    assert.equal(sends, 0);
    assert.equal(await pending.isPending(), false);
  });

  it("is dropped after an explicit sign-out (no session owner)", async () => {
    const storage = memoryStorage();
    let owner: string | null = "u1";
    let sends = 0;
    const pending = createPendingOffline({ storage, getOwnerId: async () => owner, send: async () => void sends++ });
    await pending.mark();
    owner = null;
    assert.equal(await pending.sync(), true);
    assert.equal(sends, 0);
    assert.equal(await pending.isPending(), false);
  });

  it("gives up on a request the server will never accept", async () => {
    const storage = memoryStorage();
    const pending = createPendingOffline({
      storage,
      getOwnerId: async () => "u1",
      send: async () => {
        throw Object.assign(new Error("Forbidden"), { status: 403 });
      },
    });
    await pending.mark();
    assert.equal(await pending.sync(), true);
    assert.equal(await pending.isPending(), false);
  });

  it("marking with nobody signed in stores nothing", async () => {
    const storage = memoryStorage();
    const pending = createPendingOffline({ storage, getOwnerId: async () => null, send: async () => undefined });
    await pending.mark();
    assert.equal(await pending.isPending(), false);
  });
});

describe("isRetryableOfflineError", () => {
  it("retries network failures, expired sessions, throttling and server errors", () => {
    assert.equal(isRetryableOfflineError(networkError()), true);
    assert.equal(isRetryableOfflineError(new Error("timeout")), true);
    for (const status of [401, 408, 429, 500, 502, 503]) {
      assert.equal(isRetryableOfflineError({ status }), true, String(status));
    }
  });

  it("does not retry other client errors", () => {
    for (const status of [400, 403, 404, 409, 422]) {
      assert.equal(isRetryableOfflineError({ status }), false, String(status));
    }
  });
});

describe("offlineRetryDelayMs", () => {
  it("backs off from 2 s and caps at 60 s", () => {
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5, 6, 20].map(offlineRetryDelayMs),
      [2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000],
    );
  });
});
