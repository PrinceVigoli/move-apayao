import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HOLD_IDLE,
  SOS_ACTION_DISABLED_TEXT,
  SOS_ACTION_TONES,
  SOS_ACTIVE_POLL_MS,
  SOS_CANCEL_RETRY_MS,
  SOS_CLOSED_BODY,
  SOS_CLOSED_TITLE,
  SOS_FIX_MAX_AGE_MS,
  SOS_HOLD_MS,
  SOS_LOCATION_BACKOFF_MS,
  SOS_LOCATION_INTERVAL_MS,
  SOS_LOCATION_RETRY_MS,
  SOS_PAGE_BG,
  SOS_RAISE_RETRY_MS,
  applyActivePoll,
  applyCancelResult,
  applyLocationResult,
  applyRaiseResult,
  canCancelSos,
  closedByOffice,
  createSosState,
  holdJustFired,
  holdOutcome,
  holdProgress,
  holdReducer,
  holdSecondsLeft,
  holdStep,
  locationBody,
  mergeStickyCancel,
  nextTriggerState,
  parseSosState,
  sosLocationReasonFor,
  sosNotDelivered,
  sosNotSentBody,
  sosOverlayPlacement,
  sosOwnerFrom,
  sosSentBody,
  raiseBody,
  requestSosCancel,
  showNoSignal,
  showSmsFallback,
  sosForOwner,
  sosIsActive,
  sosOutboxNext,
  sosSmsText,
  sosSmsUrl,
  takesSms,
  withFix,
  type HoldState,
  type SosFix,
  type SosHttpResult,
  type SosLocalState,
} from "./sos-core";
import { contrastRatio } from "./contrast";
import { locationTaskShouldRun, sosNoticeKey, taskTickAction } from "./location-mode";
import { NO_ACTIVE_WORK, resolveDriverGate, withSosWork } from "./driver-gates";

const T0 = 1_800_000_000_000;
const FIX: SosFix = { lat: 18.0123, lon: 121.1234, accuracyM: 8, capturedAt: T0 - 5_000 };
const OWNER = "driver-1";
const REQ = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";

const fresh = (fix: SosFix | null = FIX) => createSosState({ ownerId: OWNER, requestId: REQ, now: T0, fix });
const ok = (sos: object, extra: object = {}): SosHttpResult => ({ kind: "ok", status: 200, body: { sos, ...extra } });
const http = (status: number, code: string | null = null, body: unknown = null): SosHttpResult => ({
  kind: "http",
  status,
  code,
  body,
});
const NET: SosHttpResult = { kind: "network" };
const OPEN = { id: 41, status: "open", acknowledged: false };

function opened(now = T0 + 1_000): SosLocalState {
  const r = applyRaiseResult(fresh(), ok(OPEN, { outcome: "created" }), now);
  assert.ok(r.state);
  return r.state;
}

// --- Trigger state machine ---------------------------------------------------

test("hold: fires once after exactly 3 s of holding", () => {
  let s: HoldState = HOLD_IDLE;
  s = holdReducer(s, { type: "press_in", now: T0 });
  assert.equal(s.kind, "holding");
  const before = holdReducer(s, { type: "tick", now: T0 + SOS_HOLD_MS - 1 });
  assert.equal(before.kind, "holding");
  assert.equal(holdJustFired(s, before), false);
  const fired = holdReducer(before, { type: "tick", now: T0 + SOS_HOLD_MS });
  assert.equal(fired.kind, "fired");
  assert.equal(holdJustFired(before, fired), true);
  // Still held: further ticks and presses do not fire again (single flight).
  const again = holdReducer(fired, { type: "tick", now: T0 + 10_000 });
  assert.equal(holdJustFired(fired, again), false);
  assert.equal(holdReducer(fired, { type: "press_in", now: T0 + 10_000 }).kind, "fired");
  // Releasing returns to idle, ready for a later SOS.
  assert.equal(holdReducer(fired, { type: "release", now: T0 + 11_000 }).kind, "idle");
});

test("hold: letting go early cancels; a pocket tap never fires", () => {
  let s = holdReducer(HOLD_IDLE, { type: "press_in", now: T0 });
  s = holdReducer(s, { type: "tick", now: T0 + 2_000 });
  const released = holdReducer(s, { type: "release", now: T0 + 2_999 });
  assert.equal(released.kind, "idle");
  assert.equal(holdJustFired(s, released), false);
  const tap = holdReducer(holdReducer(HOLD_IDLE, { type: "press_in", now: T0 }), { type: "release", now: T0 + 120 });
  assert.equal(tap.kind, "idle");
});

test("hold: a release after the full 3 s (late tick) still fires", () => {
  const s = holdReducer(HOLD_IDLE, { type: "press_in", now: T0 });
  const r = holdReducer(s, { type: "release", now: T0 + SOS_HOLD_MS + 40 });
  assert.equal(r.kind, "fired");
  assert.equal(holdJustFired(s, r), true);
});

test("hold: progress ring and seconds left", () => {
  const s = holdReducer(HOLD_IDLE, { type: "press_in", now: T0 });
  assert.equal(holdProgress(HOLD_IDLE, T0), 0);
  assert.equal(holdProgress(s, T0 + 1_500), 0.5);
  assert.equal(holdProgress(s, T0 + 9_000), 1);
  assert.equal(holdProgress({ kind: "fired" }, T0), 1);
  assert.equal(holdSecondsLeft(s, T0), 3);
  assert.equal(holdSecondsLeft(s, T0 + 1_001), 2);
  assert.equal(holdSecondsLeft(s, T0 + 2_999), 1);
});

// --- Request-id reuse (A8) ---------------------------------------------------------

test("raise: every retry resends the same sosRequestId, 15 s apart", () => {
  let s = fresh();
  assert.deepEqual(sosOutboxNext(s, T0), { kind: "raise" });
  const ids: unknown[] = [];
  for (let i = 0; i < 4; i += 1) {
    const now = T0 + i * SOS_RAISE_RETRY_MS;
    assert.equal(sosOutboxNext(s, now).kind, "raise", `attempt ${i} is due`);
    ids.push(raiseBody(s, now).sosRequestId);
    const failure = [NET, http(503), http(429), http(408)][i];
    const r = applyRaiseResult(s, failure, now);
    assert.equal(r.event, "retry");
    assert.ok(r.state);
    s = r.state;
    assert.equal(s.raiseAttempts, i + 1);
    assert.equal(s.nextRaiseAt, now + SOS_RAISE_RETRY_MS);
    assert.deepEqual(sosOutboxNext(s, now + SOS_RAISE_RETRY_MS - 1), { kind: "wait", until: now + SOS_RAISE_RETRY_MS });
  }
  assert.deepEqual(ids, [REQ, REQ, REQ, REQ]);
});

test("raise body: lat and lon together or neither; sentAt always; stale fix left out", () => {
  const withPos = raiseBody(fresh(), T0);
  assert.equal(withPos.lat, FIX.lat);
  assert.equal(withPos.lon, FIX.lon);
  assert.equal(withPos.accuracyM, 8);
  assert.equal(withPos.capturedAt, new Date(FIX.capturedAt).toISOString());
  assert.equal(withPos.sentAt, new Date(T0).toISOString());
  const none = raiseBody(fresh(null), T0);
  assert.equal("lat" in none || "lon" in none, false);
  assert.equal(none.sosRequestId, REQ);
  const stale = raiseBody(fresh({ ...FIX, capturedAt: T0 - SOS_FIX_MAX_AGE_MS - 1 }), T0);
  assert.equal("lat" in stale || "lon" in stale, false);
});

test("raise: 400 drops the fix and retries at once with the same id", () => {
  const r = applyRaiseResult(fresh(), http(400), T0);
  assert.ok(r.state);
  assert.equal(r.state.fix, null);
  assert.equal(r.state.nextRaiseAt, T0);
  assert.equal(raiseBody(r.state, T0).sosRequestId, REQ);
});

test("raise: 201 created, 200 reused and 200 replay-open all open it", () => {
  for (const outcome of ["created", "reused", "replay"]) {
    const r = applyRaiseResult(fresh(), ok({ ...OPEN, status: "reviewing", acknowledged: true }, { outcome }), T0);
    assert.equal(r.event, "accepted");
    assert.equal(r.state?.phase, "open");
    assert.equal(r.state?.sosId, 41);
    assert.equal(r.state?.acknowledged, true);
    assert.equal(r.state?.openedAt, T0);
  }
});

test("raise: a replay of a resolved SOS clears the local SOS", () => {
  const r = applyRaiseResult(fresh(), ok({ id: 41, status: "resolved" }, { outcome: "replay" }), T0);
  assert.deepEqual(r, { state: null, event: "closed" });
});

test("raise: 403 SOS_DRIVER_PROFILE_REQUIRED is refused and never retried", () => {
  const r = applyRaiseResult(fresh(), http(403, "SOS_DRIVER_PROFILE_REQUIRED"), T0);
  assert.equal(r.state?.phase, "refused");
  assert.deepEqual(sosOutboxNext(r.state, T0 + 60_000), { kind: "none" });
  assert.equal(sosIsActive(r.state), false);
  assert.equal(requestSosCancel(r.state!, T0), null);
});

// --- Send cadence and stop rules ---------------------------------------------------

test("location: every 30 s after the raise, which carried its own point", () => {
  let s = opened(T0);
  assert.deepEqual(sosOutboxNext(s, T0 + 1), { kind: "wait", until: T0 + SOS_LOCATION_INTERVAL_MS });
  const at = T0 + SOS_LOCATION_INTERVAL_MS;
  assert.equal(sosOutboxNext(s, at).kind, "location");
  s = withFix(s, { ...FIX, capturedAt: at - 1_000 });
  const body = locationBody(s, at);
  assert.ok(body);
  assert.equal(body.sentAt, new Date(at).toISOString());
  const r = applyLocationResult(s, ok(OPEN, { stored: false }), at);
  assert.equal(r.state?.nextLocationAt, at + SOS_LOCATION_INTERVAL_MS);
  // 2 in any minute, ticking every second: far under the 120 a minute limit.
  let sends = 0;
  let cur = r.state!;
  for (let t = at + 1_000; t <= at + 60_000; t += 1_000) {
    if (sosOutboxNext(cur, t).kind === "location") {
      sends += 1;
      cur = applyLocationResult(cur, ok(OPEN), t).state!;
    }
  }
  assert.equal(sends, 2);
});

test("location: no fix in the raise means the first location is due at once", () => {
  const r = applyRaiseResult(fresh(null), ok(OPEN), T0);
  assert.equal(sosOutboxNext(r.state, T0).kind, "location");
});

test("location: stale or pre-trigger fixes are never sent", () => {
  const s = opened(T0);
  const at = T0 + SOS_LOCATION_INTERVAL_MS;
  assert.equal(locationBody({ ...s, fix: { ...FIX, capturedAt: at - SOS_FIX_MAX_AGE_MS - 1 } }, at), null);
  // withFix never replaces a newer fix with an older one.
  assert.equal(withFix(s, { ...FIX, capturedAt: FIX.capturedAt - 1 }).fix, s.fix);
  // The trigger fix (5 s before) is fine; one from 10 minutes before is not.
  assert.ok(locationBody(s, T0 + 1_000));
  const early = { ...s, fix: { ...FIX, capturedAt: T0 - 10 * 60_000 } };
  assert.equal(locationBody(early, T0 + 1_000), null);
});

test("location: stop on 409 SOS_CLOSED (closed) and 404 SOS_NOT_FOUND", () => {
  const s = opened();
  assert.deepEqual(
    applyLocationResult(s, http(409, "SOS_CLOSED", { sos: { id: 41, status: "resolved" } }), T0),
    { state: null, event: "closed" },
  );
  assert.deepEqual(applyLocationResult(s, http(404, "SOS_NOT_FOUND"), T0), { state: null, event: "closed" });
  assert.deepEqual(sosOutboxNext(null, T0), { kind: "none" });
});

test("location: any 409 SOS_CLOSED stops sending for that id", () => {
  const s = opened();
  assert.deepEqual(applyLocationResult(s, http(409, "SOS_CLOSED", { sos: { id: 41, status: "open" } }), T0), {
    state: null,
    event: "closed",
  });
  // A point too old for its SOS is a 200 stored:false: keep going.
  const r = applyLocationResult(s, ok(OPEN, { stored: false }), T0);
  assert.equal(r.state?.phase, "open");
  assert.equal(r.state?.nextLocationAt, T0 + SOS_LOCATION_INTERVAL_MS);
});

test("sentAt is regenerated on every send, including retries", () => {
  let s = fresh();
  const first = raiseBody(s, T0).sentAt;
  s = applyRaiseResult(s, NET, T0).state!;
  const retry = raiseBody(s, T0 + SOS_RAISE_RETRY_MS).sentAt;
  assert.notEqual(first, retry);
  assert.equal(retry, new Date(T0 + SOS_RAISE_RETRY_MS).toISOString());
  const o = opened(T0);
  assert.equal(locationBody(o, T0 + 31_000)?.sentAt, new Date(T0 + 31_000).toISOString());
});

test("raise: a replay names a different open SOS in currentOpen -> adopt it", () => {
  const resolvedReplay = ok({ id: 41, status: "resolved" }, { outcome: "replay", currentOpen: { id: 55, status: "open" } });
  const r = applyRaiseResult(fresh(), resolvedReplay, T0);
  assert.equal(r.event, "accepted");
  assert.equal(r.state?.sosId, 55);
  const openReplay = ok(OPEN, { outcome: "replay", currentOpen: { id: 56, status: "reviewing", acknowledged: true } });
  assert.equal(applyRaiseResult(fresh(), openReplay, T0).state?.sosId, 56);
  // currentOpen null on a created raise: follow sos.
  assert.equal(applyRaiseResult(fresh(), ok(OPEN, { outcome: "created", currentOpen: null }), T0).state?.sosId, 41);
});

test("raise: 401 (account inactive or deleted) is not retried", () => {
  const r = applyRaiseResult(fresh(), http(401), T0);
  assert.equal(r.state?.phase, "refused");
  assert.deepEqual(sosOutboxNext(r.state, T0 + 60_000), { kind: "none" });
});

test("location: 429 backs off a minute; no answer retries in 15 s; 400 drops the point", () => {
  const s = opened();
  assert.equal(applyLocationResult(s, http(429), T0).state?.nextLocationAt, T0 + SOS_LOCATION_BACKOFF_MS);
  assert.equal(applyLocationResult(s, NET, T0).state?.nextLocationAt, T0 + SOS_LOCATION_RETRY_MS);
  assert.equal(applyLocationResult(s, http(400), T0).state?.fix, null);
});

test("location: a stale id follows the server's current open SOS (A8)", () => {
  const r = applyLocationResult(opened(), ok({ id: 77, status: "open", acknowledged: true }), T0);
  assert.equal(r.state?.sosId, 77);
  assert.equal(r.state?.acknowledged, true);
});

test("cancel: waits for the raise, stops location sends, clears on 200/409/404", () => {
  // Cancel while still sending: the raise goes first (the cancel needs an id).
  const sending = requestSosCancel(fresh(), T0)!;
  assert.equal(sosOutboxNext(sending, T0).kind, "raise");
  const accepted = applyRaiseResult(sending, ok(OPEN), T0).state!;
  assert.equal(accepted.cancelRequested, true);
  assert.equal(sosOutboxNext(accepted, T0 + 1).kind, "cancel");
  // Open with a cancel pending: no more location sends.
  const s = requestSosCancel(opened(), T0)!;
  assert.equal(sosOutboxNext(s, T0 + 10 * SOS_LOCATION_INTERVAL_MS).kind, "cancel");
  assert.deepEqual(applyCancelResult(s, ok({ ...OPEN, status: "resolved" }), T0), { state: null, event: "closed" });
  assert.deepEqual(
    applyCancelResult(s, ok({ ...OPEN, status: "resolved" }, { idempotentReplay: true }), T0),
    { state: null, event: "closed" },
  );
  assert.deepEqual(applyCancelResult(s, http(409, "SOS_CLOSED", { sos: { id: 41, status: "resolved" } }), T0), {
    state: null,
    event: "closed",
  });
  // Clear only for the id this phone holds.
  const other = applyCancelResult(s, ok({ id: 99, status: "resolved" }), T0);
  assert.equal(other.event, "retry");
  assert.equal(other.state?.sosId, 41);
  assert.equal(applyCancelResult(s, http(409, "SOS_CLOSED", null), T0).event, "retry");
  assert.deepEqual(applyCancelResult(s, http(404, "SOS_NOT_FOUND"), T0), { state: null, event: "closed" });
  const retry = applyCancelResult(s, NET, T0);
  assert.equal(retry.state?.nextCancelAt, T0 + SOS_CANCEL_RETRY_MS);
  assert.deepEqual(sosOutboxNext(retry.state, T0 + 1), { kind: "wait", until: T0 + SOS_CANCEL_RETRY_MS });
});

test("after a cancel, the next trigger gets a fresh request id (minted, never reused)", () => {
  let minted = 0;
  const mint = () => `id-${(minted += 1)}`;
  const input = { ownerId: OWNER, now: T0, fix: FIX };
  // First hold: a new record with the minted id.
  const first = nextTriggerState(null, input, mint);
  assert.equal(first.requestId, "id-1");
  // A second hold while it is sending or open: the same record, no new id.
  assert.equal(nextTriggerState(first, input, mint), first);
  assert.equal(minted, 1);
  // The cancel cleared it: the next hold mints a new id.
  const cancelled = applyCancelResult(
    { ...first, sosId: 41, phase: "open", openedAt: T0, cancelRequested: true },
    ok({ id: 41, status: "resolved" }),
    T0 + 1,
  );
  assert.equal(cancelled.state, null);
  const again = nextTriggerState(cancelled.state, { ...input, now: T0 + 60_000 }, mint);
  assert.equal(again.requestId, "id-2");
  assert.notEqual(raiseBody(again, T0 + 60_000).sosRequestId, raiseBody(first, T0).sosRequestId);
  // A refused record, or another account's, never blocks a new trigger.
  const refused = applyRaiseResult(first, http(403), T0).state;
  assert.equal(nextTriggerState(refused, input, mint).requestId, "id-3");
  assert.equal(nextTriggerState(first, { ...input, ownerId: "driver-2" }, mint).requestId, "id-4");
});

test("raise: any 403, with or without a code, is refused (not 'no signal')", () => {
  const r = applyRaiseResult(fresh(), http(403), T0);
  assert.equal(r.state?.phase, "refused");
  assert.deepEqual(sosOutboxNext(r.state, T0 + 60_000), { kind: "none" });
  assert.equal(showNoSignal({ deviceOffline: false, state: r.state }), false);
});

test("sticky cancel: a write from a stale read keeps 'I'm safe' (M2)", () => {
  const open = opened();
  const cancelled = requestSosCancel(open, T0 + 2_000)!;
  // A location result computed from the pre-cancel record.
  const stale = applyLocationResult(open, ok({ id: 41, status: "open" }), T0 + 3_000).state!;
  assert.equal(stale.cancelRequested, false);
  const merged = mergeStickyCancel(cancelled, stale)!;
  assert.equal(merged.cancelRequested, true);
  assert.equal(sosOutboxNext(merged, T0 + 3_000).kind, "cancel");
  // A clear, or a different SOS, is not touched.
  assert.equal(mergeStickyCancel(cancelled, null), null);
  const other = { ...stale, sosId: 77, requestId: "other" };
  assert.equal(mergeStickyCancel(cancelled, other), other);
});

test("active poll: a late answer never reopens a cleared SOS (M1 tombstone)", () => {
  const tomb = { sosId: 41, clearedAt: T0 + 10_000 };
  // Asked before the clear: ignored, whatever it names.
  assert.deepEqual(
    applyActivePoll(null, { sos: { id: 41, status: "open" }, requestedAt: T0 + 9_000 }, OWNER, T0 + 11_000, tomb),
    { state: null, event: "none" },
  );
  // Asked after, but naming the cleared id (the server had not caught up).
  assert.deepEqual(
    applyActivePoll(null, { sos: { id: 41, status: "open" }, requestedAt: T0 + 12_000 }, OWNER, T0 + 13_000, tomb),
    { state: null, event: "none" },
  );
  // A different SOS asked after the clear (raised on another phone): restored.
  const other = applyActivePoll(null, { sos: { id: 50, status: "open" }, requestedAt: T0 + 12_000 }, OWNER, T0 + 13_000, tomb);
  assert.equal(other.event, "accepted");
  assert.equal(other.state?.sosId, 50);
});

test("round 3: the SOS notice key changes with the shift, and only then", () => {
  assert.equal(sosNoticeKey({ sos: false, shift: true }), "none");
  assert.equal(sosNoticeKey({ sos: false, shift: false }), "none");
  // Going online or offline during an SOS changes the body: a restart.
  assert.equal(sosNoticeKey({ sos: true, shift: false }), "sos");
  assert.equal(sosNoticeKey({ sos: true, shift: true }), "sos_shift");
});

test("I2: the task tick stops when neither an SOS nor a shift needs it", () => {
  assert.equal(taskTickAction({ sosOpen: false, shiftSaved: false, shiftHeldHere: false }), "stop");
  assert.equal(taskTickAction({ sosOpen: true, shiftSaved: false, shiftHeldHere: false }), "sos_only");
  assert.equal(taskTickAction({ sosOpen: true, shiftSaved: true, shiftHeldHere: false }), "dispatch");
  assert.equal(taskTickAction({ sosOpen: false, shiftSaved: true, shiftHeldHere: false }), "dispatch");
  // Go-online starts the task just before it saves the key.
  assert.equal(taskTickAction({ sosOpen: false, shiftSaved: false, shiftHeldHere: true }), "dispatch");
});

test("I3: one SOS button per signed-in screen (shared slot or the screen's own)", () => {
  // The screen's own button.
  for (const s of [
    ["(tabs)"],
    ["(tabs)", "index"],
    ["trip", "[id]"],
    ["trip", "[id]", "navigate"],
    ["trip", "[id]", "chat"],
  ]) {
    assert.equal(sosOverlayPlacement(s), null, s.join("/"));
  }
  // Signed out: none.
  assert.equal(sosOverlayPlacement(["(auth)", "login"]), null);
  assert.equal(sosOverlayPlacement([]), null);
  for (const tab of ["trips", "earnings", "charging", "profile"]) {
    assert.equal(sosOverlayPlacement(["(tabs)", tab]), "tabs", tab);
  }
  for (const s of [["account"], ["faq"], ["wellness"], ["legal", "[doc]"], ["+not-found"]]) {
    assert.equal(sosOverlayPlacement(s), "side", s.join("/"));
  }
});

test("round 2: a restored session (no `user`) still has an SOS owner", () => {
  // Cold start: AuthContext restores the session without setting `user`.
  assert.equal(sosOwnerFrom({ isLoading: false, isAuthenticated: true, sessionUserId: OWNER, userId: null }), OWNER);
  // Fresh sign-in: either source works; `user.id` wins over a stale key.
  assert.equal(sosOwnerFrom({ isLoading: false, isAuthenticated: true, sessionUserId: null, userId: OWNER }), OWNER);
  assert.equal(sosOwnerFrom({ isLoading: false, isAuthenticated: true, sessionUserId: "stale", userId: OWNER }), OWNER);
  // Loading or signed out: none.
  assert.equal(sosOwnerFrom({ isLoading: true, isAuthenticated: false, sessionUserId: OWNER, userId: null }), null);
  assert.equal(sosOwnerFrom({ isLoading: false, isAuthenticated: false, sessionUserId: OWNER, userId: null }), null);
});

test("round 2: a cold start never stops the task before the SOS record is known", () => {
  const base = { isLoading: false, isAuthenticated: true, ownerId: OWNER, loadedFor: OWNER, active: false };
  // Auth still loading (an SOS may be stored): say nothing.
  assert.equal(sosLocationReasonFor({ ...base, isLoading: true, isAuthenticated: false, ownerId: null, loadedFor: null }), null);
  // Signed in, owner known, record not read yet: say nothing.
  assert.equal(sosLocationReasonFor({ ...base, loadedFor: null }), null);
  // Signed in, owner id still being read: say nothing.
  assert.equal(sosLocationReasonFor({ ...base, ownerId: null, loadedFor: null }), null);
  // Record read: on while open, off when none.
  assert.equal(sosLocationReasonFor({ ...base, active: true }), true);
  assert.equal(sosLocationReasonFor(base), false);
  // Signed out (after loading): off.
  assert.equal(sosLocationReasonFor({ ...base, isAuthenticated: false, ownerId: null, loadedFor: null }), false);
});

test("round 2: a new trigger never adopts the SOS this phone just cleared", () => {
  const tomb = { sosId: 41, clearedAt: T0 + 10_000 };
  const sending = createSosState({ ownerId: OWNER, requestId: "new", now: T0 + 20_000, fix: null });
  const late = applyActivePoll(sending, { sos: { id: 41, status: "open" }, requestedAt: T0 + 9_000 }, OWNER, T0 + 21_000, tomb);
  assert.equal(late.state, sending);
  assert.equal(late.event, "none");
  // Its own SOS, learned by a poll after the clear: adopted (answer lost).
  const own = applyActivePoll(sending, { sos: { id: 60, status: "open" }, requestedAt: T0 + 22_000 }, OWNER, T0 + 23_000, tomb);
  assert.equal(own.state?.sosId, 60);
});

test("round 2: the sign-in card names the driver who can send it", () => {
  assert.match(sosNotSentBody("Ana Cruz"), /Sign in as Ana Cruz to send it/);
  assert.match(sosNotSentBody(null), /same driver account/);
});

test("I4: only an SOS still sending counts as not delivered", () => {
  assert.equal(sosNotDelivered(fresh()), true);
  assert.equal(sosNotDelivered(opened()), false);
  assert.equal(sosNotDelivered(applyRaiseResult(fresh(), http(403), T0).state), false);
  assert.equal(sosNotDelivered(null), false);
  // The SMS text survives on the record (no profile on the sign-in screen).
  const s = createSosState({ ownerId: OWNER, requestId: REQ, now: T0, fix: FIX, driverName: "Ana Cruz", plate: "ABC 123" });
  const back = parseSosState(JSON.stringify(s))!;
  assert.match(sosSmsText({ driverName: back.driverName, plate: back.plate, fix: back.fix }), /^MOVE SOS: Ana Cruz, ABC 123, at /);
});

test("active poll: null closes an open SOS only when asked after it opened", () => {
  const s = opened(T0 + 1_000);
  assert.deepEqual(applyActivePoll(s, { sos: null, requestedAt: T0 + 500 }, OWNER, T0 + 2_000), { state: s, event: "none" });
  assert.deepEqual(applyActivePoll(s, { sos: null, requestedAt: T0 + 1_000 + SOS_ACTIVE_POLL_MS }, OWNER, T0 + 40_000), {
    state: null,
    event: "closed",
  });
  // While still sending, a null poll is not a resolve.
  const sending = fresh();
  assert.equal(applyActivePoll(sending, { sos: null, requestedAt: T0 + 9_000 }, OWNER, T0 + 9_500).state, sending);
});

test("active poll: the raise landed but its answer was lost -> adopt it", () => {
  const r = applyActivePoll(fresh(), { sos: { id: 41, status: "open" }, requestedAt: T0 }, OWNER, T0 + 1_000);
  assert.equal(r.event, "accepted");
  assert.equal(r.state?.phase, "open");
  assert.equal(r.state?.sosId, 41);
});

// --- What an open SOS says -----------------------------------------------------------

const WITH_PLACE = "The MOVE Apayao office has been alerted with your location.";
const WITHOUT_PLACE =
  "The MOVE Apayao office has your SOS, but not where you are. Turn on Location, or call and tell them.";

test("an open SOS speaks of the driver's location only when the office got one", () => {
  assert.equal(sosSentBody(opened()), WITH_PLACE);
  // Location is off: the alert goes out without a place.
  const none = applyRaiseResult(fresh(null), ok(OPEN), T0).state!;
  assert.equal(sosSentBody(none), WITHOUT_PLACE);
  assert.equal(sosSentBody(parseSosState(JSON.stringify(none))!), WITHOUT_PLACE, "after a restart too");
  // Location is turned on: the page changes by itself, but not before the place has arrived.
  const found = withFix(none, { ...FIX, capturedAt: T0 + 20_000 });
  assert.equal(sosSentBody(found), WITHOUT_PLACE, "found");
  const failed = applyLocationResult(found, NET, T0 + 20_000).state!;
  assert.equal(sosSentBody(failed), WITHOUT_PLACE, "found, but no signal");
  assert.equal(sosSentBody(applyLocationResult(failed, ok(OPEN, { stored: false }), T0 + 40_000).state!), WITHOUT_PLACE, "not taken");
  const there = applyLocationResult(failed, ok(OPEN, { stored: true }), T0 + 40_000).state!;
  assert.equal(sosSentBody(there), WITH_PLACE);
  // From then on it stays, whatever becomes of the next one.
  assert.equal(sosSentBody(applyLocationResult(there, NET, T0 + 60_000).state!), WITH_PLACE);
  assert.equal(sosSentBody(applyLocationResult(there, ok(OPEN, { stored: false }), T0 + 60_000).state!), WITH_PLACE);
  assert.equal(sosSentBody(parseSosState(JSON.stringify(there))!), WITH_PLACE, "after a restart too");
  // No signal for long, and no new place: the old one was left out of the alert.
  const old = applyRaiseResult(fresh({ ...FIX, capturedAt: T0 - SOS_FIX_MAX_AGE_MS - 1 }), ok(OPEN), T0).state!;
  assert.equal(sosSentBody(old), WITHOUT_PLACE);
});

test("an SOS taken over from the server: this phone does not know if the office has a place", () => {
  const adopted = applyActivePoll(null, { sos: OPEN, requestedAt: T0 }, OWNER, T0).state!;
  assert.equal(sosSentBody(adopted), "The MOVE Apayao office has your SOS.");
  // From here on this phone sends where it is.
  const found = withFix(adopted, { ...FIX, capturedAt: T0 + 20_000 });
  assert.equal(sosSentBody(found), "The MOVE Apayao office has your SOS.");
  assert.equal(sosSentBody(applyLocationResult(found, ok(OPEN, { stored: true }), T0 + 20_000).state!), WITH_PLACE);
});

test("an SOS that the app before this one stored: its place went with the alert", () => {
  const { placeSent: _, ...before } = opened();
  assert.equal(sosSentBody(parseSosState(JSON.stringify(before))!), WITH_PLACE);
  assert.equal(sosSentBody(parseSosState(JSON.stringify({ ...before, fix: null }))!), WITHOUT_PLACE);
});

test("wiring: the SOS page and the spoken text say that same sentence", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(
    read("../components/SosScreen.tsx"),
    /state\?\.phase === "open"\) \{\s*title = SOS_SENT_TITLE;\s*body = sosSentBody\(state\);\s*\}/,
  );
  assert.match(
    read("../contexts/SosContext.tsx"),
    /if \(state && event === "accepted"\) \{[\s\S]*?announceForAccessibility\(`\$\{SOS_SENT_TITLE\}\. \$\{sosSentBody\(state\)\}`\);\s*\} else if/,
  );
});

test("who closed an SOS: the office, unless the driver asked for it himself", () => {
  assert.equal(closedByOffice(opened()), true);
  // The office closed it before this phone knew that it had arrived.
  assert.equal(closedByOffice(fresh()), true);
  // "I'm safe" was confirmed, also while the SOS was still being sent.
  assert.equal(closedByOffice(requestSosCancel(opened(), T0)), false);
  assert.equal(closedByOffice(requestSosCancel(fresh(), T0)), false);
  // Nothing known about it: nothing is said about the office.
  assert.equal(closedByOffice(null), false);
});

test("wiring: a box says that the office closed the SOS; after the driver's own \"I'm safe\" there is none", () => {
  assert.equal(SOS_CLOSED_TITLE, "SOS closed");
  assert.equal(
    SOS_CLOSED_BODY,
    "The MOVE Apayao office has closed your SOS. If you still need help, hold the SOS button again or call 911.",
  );
  const context = readFileSync(new URL("../contexts/SosContext.tsx", import.meta.url), "utf8");
  // At "closed" the record is gone: the last one known is looked at, read before the new one is set.
  assert.match(context, /sosRef\.current = sos;/);
  assert.match(context, /const before = sosRef\.current;\s*setSos\(state\);/);
  assert.match(
    context,
    /event === "closed"\) \{\s*setVisible\(false\);\s*(\/\/[^\n]*\s*)?if \(closedByOffice\(before\)\) tellClosed\(\);\s*else AccessibilityInfo\.announceForAccessibility\("Your SOS is closed\."\);/,
  );
  assert.equal(context.match(/Alert\.alert\(/g)?.length, 1);
  // A locked phone, or the call to 911 in front: the box comes when the driver is back.
  assert.match(
    context,
    /const show = \(\) => Alert\.alert\(SOS_CLOSED_TITLE, SOS_CLOSED_BODY\);\s*if \(AppState\.currentState === "active"\) return show\(\);\s*const sub = AppState\.addEventListener\("change", \(next\) => \{\s*if \(next !== "active"\) return;\s*sub\.remove\(\);\s*show\(\);/,
  );
});

test("wiring: no window of Google stands between the driver and an SOS while Location is off", () => {
  // Without this, Android asks "turn on Location?" over the SOS page, and nothing is sent until the driver answers.
  const noWindow = (path: string, call: RegExp) =>
    [...readFileSync(new URL(path, import.meta.url), "utf8").matchAll(call)].map((m) =>
      /mayShowUserSettingsDialog: false/.test(m[1]!),
    );
  const once = /getCurrentPositionAsync\(\{([\s\S]*?)\}\)/g;
  const watch = /watchPositionAsync\(\s*(?:\/\/[^\n]*\s*)?\{([\s\S]*?)\},\s*\(pos\)/g;
  assert.deepEqual(noWindow("../contexts/SosContext.tsx", once), [true]);
  // Only going online, the driver's own tap, may open it: not a shift brought back, nor the position every 45 s of a ride.
  assert.deepEqual(noWindow("../contexts/DriverStatusContext.tsx", once), [false, true, true]);
  // The window pauses the app, and these begin again when it is back: in the chat it opened without end.
  assert.deepEqual(noWindow("../contexts/DriverStatusContext.tsx", watch), [true]);
  assert.deepEqual(noWindow("../hooks/useTypingLock.ts", watch), [true]);
  assert.deepEqual(noWindow("../app/trip/[id]/navigate.tsx", watch), [true]);
});

test("wiring: an SOS does not wait for a place that cannot come", () => {
  const context = readFileSync(new URL("../contexts/SosContext.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const fresh = context.match(/async function freshFix\([\s\S]*?\n\}\n/)?.[0] ?? "";
  // Location off is known at once: Google is not asked.
  assert.match(
    fresh,
    /if \(recent\) return here\(recent\);\s*if \(\(await Location\.hasServicesEnabledAsync\(\)\.catch\(\(\) => null\)\) === false\) return null;/,
  );
  // Behind the call to 911, or with the phone locked, the 10 s limit stands still: the alert goes without a place then.
  // Also when the app is behind already as the wait begins: no change is told any more.
  assert.match(
    fresh,
    /if \(step !== "raise"\) return;\s*if \(AppState\.currentState !== "active"\) return resolve\(null\);\s*left = AppState\.addEventListener\("change", \(next\) => \{\s*if \(next !== "active"\) resolve\(null\);\s*\}\);/,
  );
  // A place came, so Location is on: the updates behind the page ask at once too, not at the next check within 30 s.
  // The driver may put the phone away now, and the office must go on getting places.
  assert.match(fresh, /clearTimeout\(timer\);\s*left\?\.remove\(\);\s*return pos && here\(pos\);/);
  assert.match(
    context,
    /function here\(pos: Location\.LocationObject\): SosFix \| null \{\s*void askForPositionsAgain\(\)\.catch\(\(\) => undefined\);\s*return toFix\(pos\);\s*\}/,
  );
});

// --- Restore after restart -----------------------------------------------------------

test("restore: a stored sending SOS raises again at once with the same id", () => {
  const stored = applyRaiseResult(fresh(), NET, T0).state!;
  const raw = JSON.stringify(stored);
  const restored = parseSosState(raw);
  assert.deepEqual(restored, stored);
  const later = T0 + 10 * 60_000; // the app was killed for 10 minutes
  assert.equal(sosOutboxNext(restored, later).kind, "raise");
  assert.equal(raiseBody(restored!, later).sosRequestId, REQ);
  assert.equal(sosIsActive(restored), true);
});

test("restore: a stored open SOS resumes location sends and the screen", () => {
  const s = opened(T0);
  const restored = parseSosState(JSON.stringify(s));
  assert.equal(restored?.phase, "open");
  assert.equal(sosOutboxNext(restored, T0 + 5 * 60_000).kind, "location");
  // Restored from storage: cancel waits for the server to confirm (rule 16).
  assert.equal(canCancelSos({ state: restored, confirmedThisSession: false }), false);
  assert.equal(canCancelSos({ state: restored, confirmedThisSession: true }), true);
});

test("restore: an SOS open on the server but not on this phone is adopted", () => {
  const r = applyActivePoll(null, { sos: { id: 9, status: "reviewing", acknowledged: true }, requestedAt: T0 }, OWNER, T0);
  assert.equal(r.event, "accepted");
  assert.equal(r.state?.phase, "open");
  assert.equal(r.state?.sosId, 9);
  assert.equal(r.state?.requestId, null);
  assert.equal(r.state?.ownerId, OWNER);
  assert.deepEqual(applyActivePoll(null, { sos: null, requestedAt: T0 }, OWNER, T0), { state: null, event: "none" });
});

test("restore: unreadable, foreign-version or another account's record is ignored", () => {
  assert.equal(parseSosState(null), null);
  assert.equal(parseSosState("{oops"), null);
  assert.equal(parseSosState(JSON.stringify({ ...fresh(), v: 2 })), null);
  assert.equal(parseSosState(JSON.stringify({ ...fresh(), requestId: null })), null, "sending needs its request id");
  const s = fresh();
  assert.equal(sosForOwner(s, "someone-else"), null);
  assert.equal(sosForOwner(s, null), null, "nothing shows while signed out");
  assert.equal(sosForOwner(s, OWNER), s);
});

// --- Fallbacks, gates and the location task ----------------------------------------------

test("no signal copy and SMS fallback", () => {
  const failing = applyRaiseResult(fresh(), NET, T0).state!;
  assert.equal(showNoSignal({ deviceOffline: false, state: fresh() }), false);
  assert.equal(showNoSignal({ deviceOffline: false, state: failing }), true);
  assert.equal(showNoSignal({ deviceOffline: true, state: fresh() }), true, "NetInfo offline shows it at once");
  assert.equal(showSmsFallback({ supportPhone: null, deviceOffline: true, state: failing }), false);
  assert.equal(showSmsFallback({ supportPhone: "+639171234567", deviceOffline: true, state: fresh() }), true);
  assert.equal(showSmsFallback({ supportPhone: "+639171234567", deviceOffline: false, state: opened() }), false);
});

test("an SMS goes only to a mobile; a landline gets the call button alone", () => {
  assert.equal(takesSms("09171234567"), true);
  assert.equal(takesSms("+639171234567"), true);
  for (const landline of ["0781234567", "078123456", "0281234567", "+63781234567"]) {
    assert.equal(takesSms(landline), false, landline);
    assert.equal(showSmsFallback({ supportPhone: landline, deviceOffline: true, state: fresh() }), false, landline);
  }
  assert.equal(takesSms(null), false);
  const screen = readFileSync(new URL("../components/SosScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /\{officePhone && state && state\.phase !== "refused" && \(\s*<SosActionButton\s*title=\{SOS_CALL_OFFICE\}/);
  assert.match(screen, /\{sms && \(\s*<SosActionButton\s*title=\{SOS_SEND_SMS\}/);
  const card = readFileSync(new URL("../components/SosNotSentCard.tsx", import.meta.url), "utf8");
  assert.match(card, /\{officePhone && \([\s\S]*?\{SOS_CALL_OFFICE\}[\s\S]*?\{takesSms\(officePhone\) && \([\s\S]*?\{SOS_SEND_SMS\}/);
});

test("SMS text and link", () => {
  const text = sosSmsText({ driverName: "Juan Dela Cruz", plate: "ABC 123", fix: FIX });
  assert.equal(text, "MOVE SOS: Juan Dela Cruz, ABC 123, at https://maps.google.com/?q=18.012300,121.123400");
  assert.equal(sosSmsText({ driverName: null, plate: null, fix: null }), "MOVE SOS: MOVE driver, no plate, location unknown");
  assert.equal(sosSmsUrl("0917", "a b", "android"), "sms:0917?body=a%20b");
  assert.equal(sosSmsUrl("0917", "a b", "ios"), "sms:0917&body=a%20b");
});

test("location task runs while any reason holds (rule 15)", () => {
  assert.equal(locationTaskShouldRun({ shift: false, activeWork: false, sos: false }), false);
  assert.equal(locationTaskShouldRun({ shift: false, activeWork: false, sos: true }), true, "offline driver with an SOS");
  assert.equal(locationTaskShouldRun({ shift: true, activeWork: false, sos: false }), true);
  assert.equal(locationTaskShouldRun({ shift: false, activeWork: true, sos: false }), true);
});

test("an open SOS defers every gate but wrong_app, even with work unknown", () => {
  const work = withSosWork("unknown", true);
  assert.deepEqual(work, { ...NO_ACTIVE_WORK, sos: true });
  assert.equal(withSosWork("unknown", false), "unknown");
  const base = { wrongApp: false, needsReconsent: false, activeWork: work };
  assert.equal(resolveDriverGate({ ...base, locationOff: true }).deferred, true);
  assert.equal(resolveDriverGate({ ...base, needsMunicipality: true }).stopsBroadcasting, false);
  assert.equal(resolveDriverGate({ ...base, wrongApp: true }).deferred, false);
});

// --- Release 2 (D03): a tap opens the SOS screen, and never sends ---------------------

test("SOS button: a tap or an early release opens the SOS screen, and does not send", () => {
  const down = holdReducer(HOLD_IDLE, { type: "press_in", now: T0 });
  for (const heldMs of [0, 80, 1_500, SOS_HOLD_MS - 1]) {
    const up = holdReducer(down, { type: "release", now: T0 + heldMs });
    assert.equal(holdOutcome(down, up, false), "open_screen", `${heldMs} ms`);
  }
  // Still holding: nothing yet.
  assert.equal(holdOutcome(HOLD_IDLE, down, false), "none");
  assert.equal(holdOutcome(down, holdReducer(down, { type: "tick", now: T0 + 1_000 }), false), "none");
});

test("SOS button: the full hold fires once; letting go afterwards does nothing more", () => {
  const down = holdReducer(HOLD_IDLE, { type: "press_in", now: T0 });
  const fired = holdReducer(down, { type: "tick", now: T0 + SOS_HOLD_MS });
  assert.equal(holdOutcome(down, fired, false), "fired");
  assert.equal(holdOutcome(fired, holdReducer(fired, { type: "tick", now: T0 + 4_000 }), true), "none");
  assert.equal(holdOutcome(fired, holdReducer(fired, { type: "release", now: T0 + 5_000 }), true), "none");
  // The timer was late: the release itself completes the hold.
  assert.equal(holdOutcome(down, holdReducer(down, { type: "release", now: T0 + SOS_HOLD_MS }), false), "fired");
});

test("SOS button: after any release nothing is held, so no full ring stays on the button", () => {
  const down = holdStep(HOLD_IDLE, { type: "press_in", now: T0 }, false);
  assert.deepEqual(down, { state: { kind: "holding", startedAt: T0 }, outcome: "none" });
  // Completed by the release itself: sent once, and ready again.
  assert.deepEqual(holdStep(down.state, { type: "release", now: T0 + SOS_HOLD_MS }, false), {
    state: HOLD_IDLE,
    outcome: "fired",
  });
  assert.deepEqual(holdStep(down.state, { type: "release", now: T0 + 900 }, false), {
    state: HOLD_IDLE,
    outcome: "open_screen",
  });
  const fired = holdStep(down.state, { type: "tick", now: T0 + SOS_HOLD_MS }, false);
  assert.deepEqual(fired, { state: { kind: "fired" }, outcome: "fired" });
  assert.deepEqual(holdStep(fired.state, { type: "release", now: T0 + 5_000 }, true), {
    state: HOLD_IDLE,
    outcome: "none",
  });
});

test("SOS button: with an SOS active a tap opens its screen", () => {
  assert.equal(holdOutcome(HOLD_IDLE, HOLD_IDLE, true), "open_screen");
  assert.equal(holdOutcome(HOLD_IDLE, HOLD_IDLE, false), "none");
});

test("SOS screen: every button can be read on its own colour", () => {
  for (const [name, tone] of Object.entries(SOS_ACTION_TONES)) {
    assert.ok(contrastRatio(tone.text, tone.background ?? SOS_PAGE_BG) >= 4.5, name);
  }
  // A disabled button ("I'm safe" with no signal) is grey, but still readable.
  for (const surface of [SOS_ACTION_TONES.outline.background!, SOS_PAGE_BG]) {
    assert.ok(contrastRatio(SOS_ACTION_DISABLED_TEXT, surface) >= 4.5);
  }
  // The outline button's edge is what marks it as a button.
  assert.ok(contrastRatio(SOS_ACTION_TONES.outline.edge!, SOS_PAGE_BG) >= 3);
});

test("wiring: only the hold (or a screen reader's confirm) sends; the screen has no dark-theme buttons", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const button = read("../components/SosButton.tsx");
  assert.match(button, /outcome === "fired"\) \{\s*stopTimer\(\);\s*void sos\.trigger\(\);/);
  assert.match(button, /outcome === "open_screen"\) \{\s*stopTimer\(\);\s*sos\.open\(\);/);
  assert.equal(button.match(/sos\.trigger\(\)/g)?.length, 2);
  // The same button in both builds.
  assert.doesNotMatch(button, /APP_VARIANT|IN_APP_NAVIGATION/);
  const screen = read("../components/SosScreen.tsx");
  assert.doesNotMatch(screen, /components\/ui\/Button/);
  assert.match(screen, /<SosActionButton/);
  // "Call 911" stands once: with large text right under the title, else first of the buttons.
  assert.equal(screen.match(/title=\{SOS_CALL_911\}/g)?.length, 1);
  assert.match(screen, /const callFirst = useWindowDimensions\(\)\.fontScale >= 1\.3;/);
  assert.match(screen, /\{title\}\s*<\/Text>\s*\{callFirst && call911\}/);
  assert.match(screen, /<View style=\{styles\.actions\}>\s*\{!callFirst && call911\}/);
  const action = read("../components/SosActionButton.tsx");
  assert.match(action, /minHeight: 56/);
  assert.match(action, /fontSize: 18/);
});
