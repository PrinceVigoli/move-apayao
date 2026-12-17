import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HOLD_IDLE,
  SOS_ACTIVE_POLL_MS,
  SOS_CANCEL_RETRY_MS,
  SOS_FIX_MAX_AGE_MS,
  SOS_HOLD_MS,
  SOS_LOCATION_BACKOFF_MS,
  SOS_LOCATION_INTERVAL_MS,
  SOS_LOCATION_RETRY_MS,
  SOS_RAISE_RETRY_MS,
  applyActivePoll,
  applyCancelResult,
  applyLocationResult,
  applyRaiseResult,
  canCancelSos,
  createSosState,
  holdJustFired,
  holdProgress,
  holdReducer,
  holdSecondsLeft,
  locationBody,
  parseSosState,
  raiseBody,
  requestSosCancel,
  showNoSignal,
  showSmsFallback,
  sosForOwner,
  sosIsActive,
  sosOutboxNext,
  sosSmsText,
  sosSmsUrl,
  supportPhoneFrom,
  withFix,
  type HoldState,
  type SosFix,
  type SosHttpResult,
  type SosLocalState,
} from "./sos-core";
import { locationTaskShouldRun } from "./location-mode";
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

test("after a cancel, the next trigger gets a fresh request id", () => {
  const next = createSosState({ ownerId: OWNER, requestId: "f7c1a2b3-0000-4000-8000-000000000001", now: T0 + 60_000, fix: null });
  assert.notEqual(raiseBody(next, T0 + 60_000).sosRequestId, REQ);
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
  assert.equal(supportPhoneFrom("  "), null);
  assert.equal(supportPhoneFrom(" 0917 "), "0917");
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
