import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RESTORE_DECISIONS,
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
