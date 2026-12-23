import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SHIFT_CHECK_FITNESS_FAIL,
  SHIFT_CHECK_NOTE_MAX,
  SHIFT_CHECK_RATE_LIMITED,
  SHIFT_CHECK_UNANSWERED,
  SHIFT_CHECK_VEHICLE_FAIL,
  afterFailAction,
  afterPassAction,
  buildSubmitBody,
  failOutcome,
  failOutcomeLine,
  shiftDateStale,
  failureAnnouncement,
  failureMessages,
  goOnlinePreCheck,
  isRetryableSubmitError,
  isShiftCheckRequiredError,
  manilaDateOf,
  parseShiftCheckReason,
  restoreDecision,
  restoreServerResult,
  restoreStartFailedAction,
  shiftCheckIntro,
  shiftCheckReasonForMutation,
  shouldPromptRunsCheck,
  showDoneLine,
  submitErrorMessage,
  submitOnce,
  validateAnswers,
  SHIFT_CHECK_REASONS,
} from "./shift-check";

const ITEMS = [
  { id: "rested", group: "fitness", label: "I slept enough and feel rested." },
  { id: "well", group: "fitness", label: "I feel well enough to drive safely." },
  { id: "no_alcohol", group: "fitness", label: "No alcohol" },
  { id: "licence", group: "fitness", label: "Licence" },
  { id: "brakes_lights", group: "vehicle", label: "Brakes, lights and horn work." },
  { id: "tyres", group: "vehicle", label: "Tyres" },
  { id: "battery", group: "vehicle", label: "Battery" },
  { id: "no_warnings", group: "vehicle", label: "No warnings" },
];
const allYes = Object.fromEntries(ITEMS.map((i) => [i.id, true]));
const apiError = (status: number, data: unknown = null) => Object.assign(new Error("x"), { status, data });
const shiftCheck409 = () => apiError(409, { error: "Complete today's pre-shift check before going online.", code: "SHIFT_CHECK_REQUIRED" });
const networkError = () => Object.assign(new TypeError("Network request failed"));

describe("answer validation", () => {
  it("nothing is pre-selected: an empty form is incomplete with every item missing", () => {
    const v = validateAnswers(ITEMS, {});
    assert.equal(v.complete, false);
    assert.deepEqual(v.missing, ITEMS.map((i) => i.id));
    assert.deepEqual(v.failed, []);
  });
  it("all Yes is complete with no failures", () => {
    assert.deepEqual(validateAnswers(ITEMS, allYes), { complete: true, missing: [], failed: [] });
  });
  it("No answers are failures in checklist order; a missing one keeps it incomplete", () => {
    const v = validateAnswers(ITEMS, { ...allYes, battery: false, rested: false, tyres: undefined });
    assert.equal(v.complete, false);
    assert.deepEqual(v.missing, ["tyres"]);
    assert.deepEqual(v.failed, ["rested", "battery"]);
  });
  it("an empty checklist (not loaded) is never complete", () => {
    assert.equal(validateAnswers([], {}).complete, false);
  });
  it("buildSubmitBody sends only the checklist ids, trims the note and drops an empty one", () => {
    const body = buildSubmitBody(ITEMS, { ...allYes, extra: true } as never, "  ", "req-12345678");
    assert.deepEqual(body, { answers: allYes, clientRequestId: "req-12345678" });
    const withNote = buildSubmitBody(ITEMS, allYes, "  charged overnight ", "req-12345678");
    assert.equal(withNote?.note, "charged overnight");
  });
  it("buildSubmitBody is null while incomplete or with a note over 300 characters", () => {
    assert.equal(buildSubmitBody(ITEMS, { rested: true }, "", "req-12345678"), null);
    assert.notEqual(buildSubmitBody(ITEMS, allYes, "a".repeat(SHIFT_CHECK_NOTE_MAX), "req-12345678"), null);
    assert.equal(buildSubmitBody(ITEMS, allYes, "a".repeat(SHIFT_CHECK_NOTE_MAX + 1), "req-12345678"), null);
  });
  it("failure guidance follows the failed groups, fitness first", () => {
    assert.deepEqual(failureMessages(ITEMS, ["battery"]), [SHIFT_CHECK_VEHICLE_FAIL]);
    assert.deepEqual(failureMessages(ITEMS, ["tyres", "well"]), [SHIFT_CHECK_FITNESS_FAIL, SHIFT_CHECK_VEHICLE_FAIL]);
    assert.deepEqual(failureMessages(ITEMS, ["unknown"]), []);
    assert.match(failureAnnouncement([SHIFT_CHECK_VEHICLE_FAIL]), /^Check not passed\. Fix the problem/);
  });
  it("the Part 15 guidance copy is verbatim", () => {
    assert.equal(SHIFT_CHECK_FITNESS_FAIL, "Please don't drive today. Rest, and contact the MOVE Apayao office if you need help.");
    assert.equal(SHIFT_CHECK_VEHICLE_FAIL, "Fix the problem before driving. You can report it in Report an issue.");
  });
});

describe("409 SHIFT_CHECK_REQUIRED handling", () => {
  it("matches only a 409 with the code", () => {
    assert.equal(isShiftCheckRequiredError(shiftCheck409()), true);
    assert.equal(isShiftCheckRequiredError(apiError(409, { error: "Already queued" })), false);
    assert.equal(isShiftCheckRequiredError(apiError(400, { code: "SHIFT_CHECK_REQUIRED" })), false);
    assert.equal(isShiftCheckRequiredError(networkError()), false);
    assert.equal(isShiftCheckRequiredError(null), false);
  });
  it("maps each guarded mutation to its own copy; go-online is left to its caller", () => {
    assert.equal(shiftCheckReasonForMutation(["acceptTrip"]), "accept");
    assert.equal(shiftCheckReasonForMutation(["startWalkUpTrip"]), "walk_up");
    assert.equal(shiftCheckReasonForMutation(["joinTerminalQueue"]), "queue_join");
    assert.equal(shiftCheckReasonForMutation(["controlFixedLoopRun"]), "run_control");
    assert.equal(shiftCheckReasonForMutation(["updateDriverAvailability"]), null);
    assert.equal(shiftCheckReasonForMutation(["somethingNew"]), "check");
    assert.equal(shiftCheckReasonForMutation(undefined), "check");
  });
  it("accept and walk-up copy does not talk about going online", () => {
    assert.doesNotMatch(shiftCheckIntro("accept"), /going online/);
    assert.doesNotMatch(shiftCheckIntro("walk_up"), /going online/);
    assert.match(shiftCheckIntro("go_online"), /before going online/);
    for (const r of SHIFT_CHECK_REASONS) assert.ok(shiftCheckIntro(r).length > 0);
  });
  it("route params parse to a known reason", () => {
    assert.equal(parseShiftCheckReason("accept"), "accept");
    assert.equal(parseShiftCheckReason(["walk_up"]), "walk_up");
    assert.equal(parseShiftCheckReason("drop table"), "check");
    assert.equal(parseShiftCheckReason(undefined), "check");
  });
  it("go-online opens the check unless this session's GET says passed", () => {
    assert.equal(goOnlinePreCheck(null), "open_check");
    assert.equal(goOnlinePreCheck({ passed: false, checkedAt: "2026-12-17T00:00:00Z" }), "open_check");
    assert.equal(goOnlinePreCheck({ passed: true, checkedAt: "2026-12-17T00:00:00Z" }), "proceed");
    // The GET failed: the server's 409 still decides.
    assert.equal(goOnlinePreCheck("unavailable"), "proceed");
  });
  it("submit error messages: 429, 400 missing items, server text, offline", () => {
    assert.equal(submitErrorMessage(apiError(429), null), SHIFT_CHECK_RATE_LIMITED);
    assert.equal(submitErrorMessage(apiError(400, { error: "Invalid", missingItems: ["tyres"] }), null), SHIFT_CHECK_UNANSWERED);
    assert.equal(submitErrorMessage(apiError(400, { error: "Note is too long" }), null), "Note is too long");
    assert.equal(submitErrorMessage(networkError(), "You're offline."), "You're offline.");
  });
});

describe("clientRequestId reuse (rule 6)", () => {
  const counter = () => {
    let n = 0;
    return () => `id-${++n}-padding`;
  };
  it("automatic retries of one tap reuse its id; the next tap mints a new one", async () => {
    const mint = counter();
    const sent: string[] = [];
    let fail = 2;
    const send = async (id: string) => {
      sent.push(id);
      if (fail-- > 0) throw networkError();
      return { ok: true };
    };
    const first = await submitOnce({ send, mint });
    assert.deepEqual(sent, ["id-1-padding", "id-1-padding", "id-1-padding"]);
    assert.equal(first.clientRequestId, "id-1-padding");
    const second = await submitOnce({ send, mint });
    assert.equal(second.clientRequestId, "id-2-padding");
  });
  it("a 5xx is retried, a definite answer (400, 429, 409) or a local error is not", async () => {
    assert.equal(isRetryableSubmitError(apiError(503)), true);
    assert.equal(isRetryableSubmitError(networkError()), true);
    assert.equal(isRetryableSubmitError(apiError(400)), false);
    assert.equal(isRetryableSubmitError(apiError(429)), false);
    assert.equal(isRetryableSubmitError(shiftCheck409()), false);
    assert.equal(isRetryableSubmitError(new Error("Answer every item with Yes or No.")), false);
    let calls = 0;
    await assert.rejects(
      submitOnce({
        send: async () => {
          calls++;
          throw apiError(429);
        },
        mint: counter(),
      }),
    );
    assert.equal(calls, 1);
  });
  it("gives up after the retry budget, and stops when aborted", async () => {
    let calls = 0;
    await assert.rejects(
      submitOnce({
        send: async () => {
          calls++;
          throw networkError();
        },
        mint: counter(),
        retries: 2,
      }),
    );
    assert.equal(calls, 3);
    calls = 0;
    await assert.rejects(
      submitOnce({
        send: async () => {
          calls++;
          throw networkError();
        },
        mint: counter(),
        aborted: () => true,
      }),
    );
    assert.equal(calls, 1);
  });
});

describe("after a submit: the Go online prompt", () => {
  const TODAY = "2026-12-17";
  const onShift = { isOnShift: true, isAvailable: true, shiftCheckDate: TODAY };
  type PassInput = Parameters<typeof afterPassAction>[0];
  const pass = (input: Omit<PassInput, "today" | "variant"> & Partial<Pick<PassInput, "today" | "variant">>) =>
    afterPassAction({ today: TODAY, variant: "trike", ...input });
  it("a Go online tap carries on going online", () => {
    assert.equal(pass({ reason: "go_online", appOnline: false, profile: null, hasActiveWork: false }), "continue_go_online");
  });
  it("offline after a pass: prompt, never go online on its own", () => {
    for (const reason of ["accept", "restore", "runs", "check", "walk_up"] as const) {
      assert.equal(pass({ reason, appOnline: false, profile: null, hasActiveWork: false }), "prompt_go_online");
    }
  });
  it("e-trike: unavailable is not a hold, so no prompt (only the C-trike prompts on isAvailable)", () => {
    assert.equal(
      pass({ variant: "etrike", reason: "check", appOnline: true, profile: { isOnShift: true, isAvailable: false, shiftCheckDate: TODAY }, hasActiveWork: false }),
      "none",
    );
  });
  it("held after a pass (on shift, unavailable) with no work: prompt", () => {
    assert.equal(
      pass({ reason: "accept", appOnline: true, profile: { ...onShift, isAvailable: false }, hasActiveWork: false }),
      "prompt_go_online",
    );
    assert.equal(
      pass({ reason: "accept", appOnline: true, profile: { isOnShift: false, isAvailable: false }, hasActiveWork: false }),
      "prompt_go_online",
    );
  });
  it("I1: online and idle on a shift stamped with an earlier day: prompt (re-sending stamps today)", () => {
    const stale = { isOnShift: true, isAvailable: true, shiftCheckDate: "2026-12-16" };
    assert.equal(pass({ reason: "queue_join", appOnline: true, profile: stale, hasActiveWork: false }), "prompt_go_online");
    assert.equal(pass({ reason: "check", appOnline: true, profile: stale, hasActiveWork: false, variant: "ejeep" }), "prompt_go_online");
    // An old-build shift (null date) is valid on the server: no prompt.
    assert.equal(pass({ reason: "check", appOnline: true, profile: { ...onShift, shiftCheckDate: null }, hasActiveWork: false }), "none");
    // Today's stamp: no prompt.
    assert.equal(pass({ reason: "check", appOnline: true, profile: onShift, hasActiveWork: false }), "none");
    assert.equal(shiftDateStale(stale, TODAY), true);
    assert.equal(shiftDateStale({ ...stale, isOnShift: false }, TODAY), false);
    assert.equal(shiftDateStale(null, TODAY), false);
  });
  it("I1: the already-passed path uses the fetched profile, which can be stale", () => {
    const stale = { isOnShift: true, isAvailable: true, shiftCheckDate: "2026-12-16" };
    // As the screen maps go_online on that path.
    assert.equal(pass({ reason: "check", appOnline: true, profile: stale, hasActiveWork: false }), "prompt_go_online");
    assert.equal(pass({ reason: "check", appOnline: true, profile: null, hasActiveWork: false }), "none");
  });
  it("M1: an online e-jeep driver is never 'available', so no prompt for that alone", () => {
    const ejeep = { isOnShift: true, isAvailable: false, shiftCheckDate: TODAY };
    assert.equal(pass({ reason: "run_control", appOnline: true, profile: ejeep, hasActiveWork: false, variant: "ejeep" }), "none");
    assert.equal(pass({ reason: "run_control", appOnline: true, profile: ejeep, hasActiveWork: false, variant: "trike" }), "prompt_go_online");
  });
  it("online and available, or busy with work: no prompt", () => {
    assert.equal(pass({ reason: "accept", appOnline: true, profile: onShift, hasActiveWork: false }), "none");
    assert.equal(
      pass({ reason: "restore", appOnline: true, profile: { ...onShift, isAvailable: false }, hasActiveWork: true }),
      "none",
    );
    assert.equal(
      pass({ reason: "restore", appOnline: true, profile: { ...onShift, isAvailable: false }, hasActiveWork: "unknown" }),
      "none",
    );
  });
  it("I2: the line after a failed check follows the refetched profile and the app state", () => {
    const held = failOutcome({ appOnline: true, profile: { isOnShift: true, isAvailable: false } });
    const ended = failOutcome({ appOnline: true, profile: { isOnShift: false, isAvailable: false } });
    const offline = failOutcome({ appOnline: false, profile: { isOnShift: false, isAvailable: false } });
    assert.equal(held, "held");
    assert.equal(ended, "ended");
    assert.equal(offline, "offline");
    assert.equal(failOutcome({ appOnline: true, profile: null }), "unknown");
    assert.match(failOutcomeLine(held, "trike"), /^Finish your current trip, then stop\./);
    assert.match(failOutcomeLine(held, "ejeep"), /^Finish your current run, then stop\./);
    assert.match(failOutcomeLine(ended, "trike"), /^Your shift has ended\./);
    assert.match(failOutcomeLine(offline, "trike"), /^You stay offline\./);
    assert.equal(failOutcomeLine("held", "etrike"), "You won't be shown on your route until a check passes.");
    assert.match(failOutcomeLine("ended", "etrike"), /^Your shift has ended\./);
    assert.doesNotMatch(failOutcomeLine("held", "etrike"), /\b(trip|run|rides?)\b/);
    for (const o of ["held", "ended", "offline", "unknown"] as const) {
      assert.doesNotMatch(failOutcomeLine(o, "trike"), /don't drive today/); // the verbatim lines stay separate
    }
  });
  it("after a fail: follow the server's off-shift, keep a held shift, never guess", () => {
    assert.equal(afterFailAction({ appOnline: true, profile: { isOnShift: false, isAvailable: false } }), "apply_server_offline");
    assert.equal(afterFailAction({ appOnline: true, profile: { isOnShift: true, isAvailable: false } }), "keep");
    assert.equal(afterFailAction({ appOnline: true, profile: null }), "keep");
    assert.equal(afterFailAction({ appOnline: false, profile: { isOnShift: false, isAvailable: false } }), "keep");
  });
});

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
  it("409 opens the check; work keeps broadcasting (rule 13)", () => {
    assert.equal(restoreDecision({ saved: true, serverResult: "shift_check_required", activeWork: false }), "offline_open_check");
    assert.equal(restoreDecision({ saved: true, serverResult: "shift_check_required", activeWork: true }), "resume_open_check");
  });
  it("I3: 409 with work unknown: the server's shift, read after the 409, decides", () => {
    const base = { saved: true, serverResult: "shift_check_required" as const, activeWork: "unknown" as const };
    assert.equal(restoreDecision({ ...base, serverOnShift: true }), "resume_open_check");
    assert.equal(restoreDecision({ ...base, serverOnShift: false }), "offline_open_check");
    assert.equal(restoreDecision({ ...base, serverOnShift: null }), "offline_open_check");
    assert.equal(restoreDecision(base), "offline_open_check");
    // Known work still keeps broadcasting whatever the read said.
    assert.equal(restoreDecision({ ...base, activeWork: true, serverOnShift: false }), "resume_open_check");
  });
  it("a network error keeps local broadcasting only with work (or unknown work)", () => {
    assert.equal(restoreDecision({ saved: true, serverResult: "network", activeWork: false }), "offline");
    assert.equal(restoreDecision({ saved: true, serverResult: "network", activeWork: true }), "resume_local");
    assert.equal(restoreDecision({ saved: true, serverResult: "network", activeWork: "unknown" }), "resume_local");
    assert.equal(restoreDecision({ saved: true, serverResult: "refused", activeWork: false }), "offline");
  });
  it("classifies the server's answer", () => {
    const opts = {
      isWrongApp: (e: unknown) => (e as { status?: number }).status === 403,
      isOffline: (e: unknown) => e instanceof TypeError,
    };
    assert.equal(restoreServerResult(null, opts), "ok");
    assert.equal(restoreServerResult(shiftCheck409(), opts), "shift_check_required");
    assert.equal(restoreServerResult(apiError(403, { code: "WRONG_SERVICE_APP" }), opts), "wrong_app");
    assert.equal(restoreServerResult(networkError(), opts), "network");
    assert.equal(restoreServerResult(apiError(502), opts), "network");
    assert.equal(restoreServerResult(apiError(400, { error: "stale" }), opts), "refused");
  });
});

describe("display (Manila day only for display)", () => {
  it("manilaDateOf switches at 16:00Z", () => {
    assert.equal(manilaDateOf(Date.parse("2026-12-16T15:59:59.999Z")), "2026-12-16");
    assert.equal(manilaDateOf(Date.parse("2026-12-16T16:00:00Z")), "2026-12-17");
  });
  it("the done line shows for a pass of the same Manila day only", () => {
    const today = { passed: true, checkedAt: "2026-12-16T22:00:00Z" }; // 06:00 Manila, 17 Dec
    assert.equal(showDoneLine(today, Date.parse("2026-12-17T09:00:00Z")), true);
    assert.equal(showDoneLine(today, Date.parse("2026-12-17T16:00:00Z")), false); // next Manila day
    assert.equal(showDoneLine({ ...today, passed: false }, Date.parse("2026-12-17T09:00:00Z")), false);
    assert.equal(showDoneLine(null, Date.now()), false);
    assert.equal(showDoneLine(undefined, Date.now()), false);
  });
  it("E-Jeep Runs prompts once per session and day, idle and offline, after a fresh GET", () => {
    const base = {
      appOnline: false,
      busy: false,
      hasActiveWork: false as boolean | "unknown",
      today: null,
      alreadyPromptedKey: null as string | null,
      promptKey: "u1:2026-12-17",
    };
    assert.equal(shouldPromptRunsCheck(base), true);
    assert.equal(shouldPromptRunsCheck({ ...base, alreadyPromptedKey: "u1:2026-12-17" }), false);
    assert.equal(shouldPromptRunsCheck({ ...base, alreadyPromptedKey: "u1:2026-12-16" }), true);
    assert.equal(shouldPromptRunsCheck({ ...base, today: undefined as never }), false);
    assert.equal(shouldPromptRunsCheck({ ...base, today: { passed: true, checkedAt: "x" } as never }), false);
    assert.equal(shouldPromptRunsCheck({ ...base, appOnline: true }), false);
    assert.equal(shouldPromptRunsCheck({ ...base, busy: true }), false);
    assert.equal(shouldPromptRunsCheck({ ...base, hasActiveWork: true }), false);
    assert.equal(shouldPromptRunsCheck({ ...base, hasActiveWork: "unknown" }), false);
  });
});
