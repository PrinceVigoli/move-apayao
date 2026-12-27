import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPendingOffline } from "./pending-offline-core";
import {
  RESTORE_DECISIONS,
  bringBackOnServer,
  restoreDecision,
  restoreServerResult,
  restoreStartFailedAction,
  type RestoreServerResult,
} from "./shift-restore";

const apiError = (status: number, data: unknown = null) => Object.assign(new Error("x"), { status, data });
const networkError = () => Object.assign(new TypeError("Network request failed"));
const olderServer409 = () =>
  apiError(409, { error: "Complete today's pre-shift check before going online.", code: "SHIFT_CHECK_REQUIRED" });

describe("restore: location sharing would not start", () => {
  it("idle: the shift is ended, so the server never keeps an app that shows offline", () => {
    assert.equal(restoreStartFailedAction(false), "offline");
  });
  it("with active work, or work not known yet, the saved shift is kept (rule 13)", () => {
    assert.equal(restoreStartFailedAction(true), "keep");
    assert.equal(restoreStartFailedAction("unknown"), "keep");
  });
});

describe("restore: the shift ends while a request hangs on a weak signal", () => {
  const hanging = () => {
    let settle!: (error?: unknown) => void;
    const promise = new Promise<void>((resolve, reject) => {
      settle = (error) => (error ? reject(error) : resolve());
    });
    return { promise, settle };
  };

  /** A driver on duty after an app start: his server, and the phone's own go-offline (lib/pending-offline-core.ts). */
  function driver() {
    const server = { onShift: true };
    const stored = new Map<string, string>();
    const pending = createPendingOffline({
      storage: {
        getItem: async (k) => stored.get(k) ?? null,
        setItem: async (k, v) => void stored.set(k, v),
        removeItem: async (k) => void stored.delete(k),
      },
      getOwnerId: async () => "driver",
      send: async () => void (server.onShift = false),
    });
    const markWentOffline = async (startedIn: number) => {
      await pending.mark(startedIn);
      await pending.sync();
    };
    let ended = false;
    const startedIn = pending.generation();
    return {
      server,
      pending,
      endDuty: () => {
        ended = true;
        return markWentOffline(pending.generation());
      },
      restore: (sendPosition: () => Promise<unknown>, sendAvailable: () => Promise<unknown>) =>
        bringBackOnServer({
          sendPosition,
          sendAvailable,
          wanted: () => !ended,
          ended: () => ended,
          takeBack: () => markWentOffline(startedIn),
        }),
    };
  }

  it("ended while the position is on its way: 'available' is never sent", async () => {
    for (const lost of [undefined, networkError()]) {
      const d = driver();
      const position = hanging();
      let available = 0;
      const restoring = d.restore(() => position.promise, async () => void (available += 1));
      await d.endDuty();
      position.settle(lost);
      assert.equal((await restoring).stale, true);
      assert.equal(available, 0);
      assert.equal(d.server.onShift, false);
    }
  });

  it("ended while 'available' is on its way: when it lands late, answered or not, it is taken back", async () => {
    for (const lost of [undefined, networkError()]) {
      const d = driver();
      const available = hanging();
      const restoring = d.restore(async () => undefined, () => available.promise);
      await new Promise((r) => setImmediate(r));
      await d.endDuty();
      assert.equal(d.server.onShift, false);
      // The older request gets through only now.
      d.server.onShift = true;
      available.settle(lost);
      assert.equal((await restoring).stale, true);
      assert.equal(d.server.onShift, false);
    }
  });

  it("a go-online after that wins: nothing is taken back", async () => {
    const d = driver();
    const available = hanging();
    const restoring = d.restore(async () => undefined, () => available.promise);
    await new Promise((r) => setImmediate(r));
    await d.endDuty();
    await d.pending.cancel();
    d.server.onShift = true;
    available.settle();
    await restoring;
    assert.equal(d.server.onShift, true);
  });

  it("not ended: the position goes first, then 'available', and the server's answer counts", async () => {
    const d = driver();
    const sent: string[] = [];
    const ok = await d.restore(async () => void sent.push("position"), async () => void sent.push("available"));
    assert.deepEqual(sent, ["position", "available"]);
    assert.deepEqual(ok, { stale: false, error: null });
    const refusal = apiError(400, { error: "stale" });
    const refused = await d.restore(() => Promise.reject(refusal), async () => void sent.push("again"));
    assert.deepEqual(refused, { stale: false, error: refusal });
    assert.equal(sent.length, 2);
    assert.equal(d.server.onShift, true);
  });
});

describe("restore (review B3)", () => {
  it("no saved shift does nothing", () => {
    assert.equal(restoreDecision({ saved: false, serverResult: "ok", activeWork: true }), "none");
  });
  it("adopts the server's answer", () => {
    assert.equal(restoreDecision({ saved: true, serverResult: "ok", activeWork: false }), "resume");
    assert.equal(restoreDecision({ saved: true, serverResult: "wrong_app", activeWork: true }), "wait_gate");
  });
  it("a network error or a refusal keeps local broadcasting only with work (or unknown work)", () => {
    assert.equal(restoreDecision({ saved: true, serverResult: "network", activeWork: false }), "offline");
    assert.equal(restoreDecision({ saved: true, serverResult: "network", activeWork: true }), "resume_local");
    assert.equal(restoreDecision({ saved: true, serverResult: "network", activeWork: "unknown" }), "resume_local");
    assert.equal(restoreDecision({ saved: true, serverResult: "refused", activeWork: false }), "offline");
    assert.equal(restoreDecision({ saved: true, serverResult: "refused", activeWork: true }), "resume_local");
  });
  it("classifies the server's answer", () => {
    const opts = {
      isWrongApp: (e: unknown) => (e as { status?: number }).status === 403,
      isOffline: (e: unknown) => e instanceof TypeError,
    };
    assert.equal(restoreServerResult(null, opts), "ok");
    assert.equal(restoreServerResult(apiError(403, { code: "WRONG_SERVICE_APP" }), opts), "wrong_app");
    assert.equal(restoreServerResult(networkError(), opts), "network");
    assert.equal(restoreServerResult(apiError(502), opts), "network");
    assert.equal(restoreServerResult(apiError(400, { error: "stale" }), opts), "refused");
  });
});

describe("restore never routes to a pre-shift check (owner decision 2026-12-23)", () => {
  const opts = {
    isWrongApp: (e: unknown) => (e as { status?: number }).status === 403,
    isOffline: (e: unknown) => e instanceof TypeError,
  };
  it("an older server's SHIFT_CHECK_REQUIRED is a plain refusal", () => {
    assert.equal(restoreServerResult(olderServer409(), opts), "refused");
  });
  it("no decision opens a check, for any server answer or work state", () => {
    assert.deepEqual([...RESTORE_DECISIONS].sort(), ["none", "offline", "resume", "resume_local", "wait_gate"]);
    const results: RestoreServerResult[] = ["ok", "wrong_app", "network", "refused"];
    for (const serverResult of results) {
      for (const activeWork of [true, false, "unknown"] as const) {
        const d = restoreDecision({ saved: true, serverResult, activeWork });
        assert.ok((RESTORE_DECISIONS as readonly string[]).includes(d), d);
        assert.doesNotMatch(d, /check/);
      }
    }
  });
});
