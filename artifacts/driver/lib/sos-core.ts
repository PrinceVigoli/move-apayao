/**
 * Driver SOS (Part 17, review A8, A9, B6, B7, C16), the pure half.
 *
 * The SOS lives in one owner-tagged record in AsyncStorage (the "outbox",
 * `moveapayao.sosOutbox`). It is written before anything is sent, so the
 * alert survives no signal, an app restart and the OS killing the app. It
 * is drained by the SOS timer in the app, by every background location task
 * tick, and at app start, all with the same `sosRequestId`, so a retry never
 * raises a second alert (A8).
 *
 * Lifecycle: the 3 s hold fires -> "sending" (raise retried every 15 s
 * until the server accepts it) -> "open" (a location every 30 s, the active
 * SOS polled every 30 s) -> cleared when the driver cancels, the office
 * resolves it (poll null, 409 SOS_CLOSED, 404 SOS_NOT_FOUND) or a replay
 * says it is resolved. "refused" is a 403: the account cannot raise an SOS.
 *
 * Plain TypeScript with no React Native imports, so it runs under node:test.
 * lib/sos-outbox.ts wires it to AsyncStorage and fetch.
 */

export const SOS_STATE_KEY = "moveapayao.sosOutbox";
const STATE_VERSION = 1;

/** Press and hold this long to send (Part 17). */
export const SOS_HOLD_MS = 3_000;
/** The raise is retried this often until the server accepts it (Part 17). */
export const SOS_RAISE_RETRY_MS = 15_000;
/** A live location is sent this often while the SOS is open (Part 17). */
export const SOS_LOCATION_INTERVAL_MS = 30_000;
/** A failed location send is retried sooner than the normal cadence. */
export const SOS_LOCATION_RETRY_MS = 15_000;
/** After a 429 (more than 120 a minute), wait longer. */
export const SOS_LOCATION_BACKOFF_MS = 60_000;
/** A failed cancel ("I'm safe") is retried this often. */
export const SOS_CANCEL_RETRY_MS = 15_000;
/** The app polls GET /drivers/me/sos/active this often while an SOS is open. */
export const SOS_ACTIVE_POLL_MS = 30_000;
/** How often the app checks the outbox (each step decides on its own cadence). */
export const SOS_TICK_MS = 5_000;

// --- Copy (Part 17) ----------------------------------------------------------

export const SOS_BUTTON_LABEL = "SOS";
export const SOS_HOLD_HINT = "Press and hold for 3 seconds to alert the MOVE Apayao office.";
export const SOS_RELEASED_EARLY = "Released early. SOS not sent. Hold for 3 seconds to send.";
export const SOS_SENT_TITLE = "SOS sent";
export const SOS_SENDING_TITLE = "Sending SOS…";
export const SOS_SENT_BODY = "The MOVE Apayao office has been alerted with your location.";
export const SOS_SENT_NO_PLACE_BODY =
  "The MOVE Apayao office has your SOS, but not where you are. Turn on Location, or call and tell them.";
/** Raised on another phone, or before this app was installed again. */
export const SOS_SENT_ELSEWHERE_BODY = "The MOVE Apayao office has your SOS.";
export const SOS_SENDING_BODY = "Keep the app open if you can. We keep trying until the office gets it.";
export const SOS_NO_SIGNAL = "No signal — still trying. Call 911 if you can.";
export const SOS_ACKNOWLEDGED = "The office has seen your SOS and is responding.";
export const SOS_CALL_911 = "Call 911";
export const SOS_CALL_OFFICE = "Call MOVE office";
export const SOS_SEND_SMS = "Send SMS instead";
export const SOS_CANCEL = "I'm safe — cancel SOS";
export const SOS_CANCEL_CONFIRM_TITLE = "Cancel SOS?";
export const SOS_CANCEL_CONFIRM_BODY = "Only cancel if you are safe. The office will see that you cancelled it.";
export const SOS_CANCEL_PENDING = "Your cancel will be sent as soon as there is signal.";
export const SOS_CANCEL_NEEDS_SIGNAL = "Saved — reconnect to cancel.";
/** The office closed it, not the driver. */
export const SOS_CLOSED_TITLE = "SOS closed";
export const SOS_CLOSED_BODY =
  "The MOVE Apayao office has closed your SOS. If you still need help, hold the SOS button again or call 911.";
export const SOS_REFUSED = "This account cannot send an SOS. Call 911 if you need help.";
export const SOS_ARM_TITLE = "Emergency";
export const SOS_ARM_BODY = "Hold the SOS button for 3 seconds to alert the MOVE Apayao office with your location.";
/** Screen readers: double-tap runs the "activate" action, which confirms first (M4). */
export const SOS_A11Y_HINT =
  "Press and hold for 3 seconds to alert the MOVE Apayao office. With a screen reader, double-tap and confirm.";
export const SOS_A11Y_CONFIRM_TITLE = "Send SOS?";
export const SOS_A11Y_CONFIRM_BODY = "Alert the MOVE Apayao office with your location now?";
export const SOS_A11Y_CONFIRM_SEND = "Send SOS";
/** The sign-in screens, while a stored SOS never reached the office (I4). */
export const SOS_NOT_SENT_TITLE = "SOS not sent";
export const SOS_NOT_SENT_BODY =
  "Your SOS has not reached the MOVE Apayao office. Sign in to send it, or call 911.";
export const SOS_NOT_SENT_DISMISS = "Dismiss";
/** Before a deliberate sign-out with an SOS on this phone (I4). */
export const SOS_SIGN_OUT_TITLE = "Your SOS is still active";
export const SOS_SIGN_OUT_SENDING =
  "Your SOS has not reached the office yet. Signing out stops sending it. Call 911 if you need help.";
export const SOS_SIGN_OUT_OPEN =
  "The office still has your SOS open, but signing out stops sharing your location with them.";
export const SOS_SIGN_OUT_STAY = "Stay signed in";
export const SOS_SIGN_OUT_CONFIRM = "Sign out anyway";

// --- Colours of the SOS screen (light in every theme) ---------------------------

export const SOS_RED = "#C81E1E";
export const SOS_PAGE_BG = "#FFF5F5";
export type SosActionTone = "solid" | "outline" | "plain";
/** Null: no fill, or no edge. */
export const SOS_ACTION_TONES: Record<SosActionTone, { text: string; background: string | null; edge: string | null }> = {
  solid: { text: "#FFFFFF", background: SOS_RED, edge: null },
  outline: { text: "#7F1D1D", background: "#FFFFFF", edge: "#7F1D1D" },
  plain: { text: "#1F2937", background: null, edge: null },
};
/** Grey, not faded: a button that waits for signal must still be readable. */
export const SOS_ACTION_DISABLED_TEXT = "#4B5563";

// --- State --------------------------------------------------------------------

export interface SosFix {
  lat: number;
  lon: number;
  accuracyM: number | null;
  /** Device time of the fix, ms. */
  capturedAt: number;
}

export type SosPhase = "sending" | "open" | "refused";

export interface SosLocalState {
  v: typeof STATE_VERSION;
  /** The signed-in user who raised it. Never sent for another account. */
  ownerId: string;
  /**
   * The A8 idempotency key, made when the hold completes and resent on every
   * raise retry. Null for an SOS adopted from the server (already accepted).
   */
  requestId: string | null;
  /** When the hold completed (device ms). */
  triggeredAt: number;
  /** Known once the server accepted the raise. */
  sosId: number | null;
  phase: SosPhase;
  /** The office acknowledged it (status reviewing). */
  acknowledged: boolean;
  /** The newest fix known; sent with the raise and used for the SMS text. */
  fix: SosFix | null;
  /** A place reached the office: with the raise, or later. */
  placeSent: boolean;
  raiseAttempts: number;
  nextRaiseAt: number;
  /** The last raise attempt got no answer (or a server error). */
  raiseFailing: boolean;
  /** When the server accepted the raise (device ms); orders the poll. */
  openedAt: number | null;
  nextLocationAt: number | null;
  /** "I'm safe" was confirmed; sent (and retried) by the outbox. */
  cancelRequested: boolean;
  nextCancelAt: number;
  /** For the SMS text on the sign-in screen, where no profile is loaded. */
  driverName: string | null;
  plate: string | null;
}

/** The SOS as the driver endpoints return it (generated `DriverSos`). */
export interface ServerSos {
  id: number;
  status: "open" | "reviewing" | "resolved" | string;
  acknowledged?: boolean;
}

/** One HTTP exchange, reduced to what the decisions need. */
export type SosHttpResult =
  | { kind: "ok"; status: number; body: unknown }
  | { kind: "http"; status: number; code: string | null; body: unknown }
  /** No answer: no signal, a timeout, or no usable session token yet. */
  | { kind: "network" };

export function createSosState(input: {
  ownerId: string;
  requestId: string;
  now: number;
  fix: SosFix | null;
  driverName?: string | null;
  plate?: string | null;
}): SosLocalState {
  return {
    driverName: input.driverName ?? null,
    plate: input.plate ?? null,
    v: STATE_VERSION,
    ownerId: input.ownerId,
    requestId: input.requestId,
    triggeredAt: input.now,
    sosId: null,
    phase: "sending",
    acknowledged: false,
    fix: input.fix,
    placeSent: false,
    raiseAttempts: 0,
    // Due at once: the first raise goes out as soon as it is stored.
    nextRaiseAt: input.now,
    raiseFailing: false,
    openedAt: null,
    nextLocationAt: null,
    cancelRequested: false,
    nextCancelAt: input.now,
  };
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function validFix(v: unknown): SosFix | null {
  const f = v as Partial<SosFix> | null;
  if (!f || !isFiniteNumber(f.lat) || !isFiniteNumber(f.lon) || !isFiniteNumber(f.capturedAt)) return null;
  if (Math.abs(f.lat) > 90 || Math.abs(f.lon) > 180) return null;
  const accuracyM = isFiniteNumber(f.accuracyM) && f.accuracyM >= 0 ? f.accuracyM : null;
  return { lat: f.lat, lon: f.lon, accuracyM, capturedAt: f.capturedAt };
}

/** The stored record, or null when missing, unreadable or from another version. */
export function parseSosState(raw: string | null): SosLocalState | null {
  if (!raw) return null;
  let s: Partial<SosLocalState>;
  try {
    s = JSON.parse(raw) as Partial<SosLocalState>;
  } catch {
    return null;
  }
  if (!s || s.v !== STATE_VERSION || typeof s.ownerId !== "string" || !s.ownerId) return null;
  if (s.phase !== "sending" && s.phase !== "open" && s.phase !== "refused") return null;
  if (s.phase === "sending" && (typeof s.requestId !== "string" || !s.requestId)) return null;
  if (s.phase === "open" && !isFiniteNumber(s.sosId)) return null;
  return {
    v: STATE_VERSION,
    ownerId: s.ownerId,
    requestId: typeof s.requestId === "string" && s.requestId ? s.requestId : null,
    triggeredAt: isFiniteNumber(s.triggeredAt) ? s.triggeredAt : 0,
    sosId: isFiniteNumber(s.sosId) ? s.sosId : null,
    phase: s.phase,
    acknowledged: s.acknowledged === true,
    fix: validFix(s.fix),
    // A record of the app before: its fix went with the alert.
    placeSent: typeof s.placeSent === "boolean" ? s.placeSent : validFix(s.fix) !== null,
    raiseAttempts: isFiniteNumber(s.raiseAttempts) ? s.raiseAttempts : 0,
    nextRaiseAt: isFiniteNumber(s.nextRaiseAt) ? s.nextRaiseAt : 0,
    raiseFailing: s.raiseFailing === true,
    openedAt: isFiniteNumber(s.openedAt) ? s.openedAt : null,
    nextLocationAt: isFiniteNumber(s.nextLocationAt) ? s.nextLocationAt : null,
    cancelRequested: s.cancelRequested === true,
    nextCancelAt: isFiniteNumber(s.nextCancelAt) ? s.nextCancelAt : 0,
    driverName: typeof s.driverName === "string" ? s.driverName : null,
    plate: typeof s.plate === "string" ? s.plate : null,
  };
}

/**
 * The hold completed (A8): an SOS already sending or open is kept as it is
 * (one alert); otherwise a new record with a freshly minted request id, so
 * a trigger after a cancel or a close never reuses an old id.
 */
export function nextTriggerState(
  current: SosLocalState | null,
  input: { ownerId: string; now: number; fix: SosFix | null; driverName?: string | null; plate?: string | null },
  mintId: () => string,
): SosLocalState {
  if (current && current.ownerId === input.ownerId && current.phase !== "refused") return current;
  return createSosState({ ...input, requestId: mintId() });
}

/**
 * M2: "I'm safe" is sticky. A write computed from a record read before the
 * cancel (another runtime, or a send in flight) must not drop it.
 */
export function mergeStickyCancel(stored: SosLocalState | null, next: SosLocalState | null): SosLocalState | null {
  if (!next || !stored || !stored.cancelRequested || next.cancelRequested) return next;
  const same =
    (stored.sosId !== null && stored.sosId === next.sosId) ||
    (stored.requestId !== null && stored.requestId === next.requestId);
  return same ? { ...next, cancelRequested: true, nextCancelAt: Math.min(next.nextCancelAt, stored.nextCancelAt) } : next;
}

/**
 * Whose SOS this is (fix round 2). A session restored at startup has no
 * `user` in AuthContext, so the stored session user id (no network: works
 * with no signal) is the fallback; `user.id` wins when present (fix round
 * 3). Null while auth loads or signed out.
 */
export function sosOwnerFrom(input: {
  isLoading: boolean;
  isAuthenticated: boolean;
  sessionUserId: string | null;
  userId: string | null;
}): string | null {
  if (input.isLoading || !input.isAuthenticated) return null;
  // Fix round 3: the signed-in user when known; the stored session key only
  // for a restored session, which has no `user`.
  return input.userId ?? input.sessionUserId ?? null;
}

/**
 * What SosProvider tells the background task (fix round 2): true/false, or
 * null to say nothing. Never "off" while auth loads, or before this owner's
 * stored record was read: a cold start must not stop a task that is
 * running for an open SOS. Off when signed out (the session check stops
 * the task anyway) or once the record is known and no SOS is open.
 */
export function sosLocationReasonFor(input: {
  isLoading: boolean;
  isAuthenticated: boolean;
  ownerId: string | null;
  loadedFor: string | null;
  active: boolean;
}): boolean | null {
  if (input.isLoading) return null;
  if (!input.isAuthenticated) return false;
  if (!input.ownerId || input.loadedFor !== input.ownerId) return null;
  return input.active;
}

/** The sign-in card's body: only this driver can send it (fix round 2). */
export function sosNotSentBody(driverName: string | null): string {
  const who = driverName?.trim();
  return who
    ? `Your SOS has not reached the MOVE Apayao office. Sign in as ${who} to send it, or call 911.`
    : "Your SOS has not reached the MOVE Apayao office. Sign in with the same driver account to send it, or call 911.";
}

/** An SOS this phone cleared, so a late poll can't bring it back (M1). */
export interface SosTombstone {
  sosId: number | null;
  clearedAt: number;
}

/**
 * Whether the SOS on the sign-in screens never reached the office (I4):
 * still sending. Any owner: the screen shows it before anyone signs in.
 */
export function sosNotDelivered(state: SosLocalState | null): boolean {
  return state !== null && state.phase === "sending";
}

/**
 * I3 (C16): where the shared SOS button floats, from the route segments.
 * Null where the screen places its own (Home/Runs, trip, navigate) or no one
 * is signed in (auth): never two on a screen.
 * "tabs": just above the floating tab bar, right. "side": right edge, a bit
 * above the middle, clear of headers, top banners and bottom actions.
 */
export function sosOverlayPlacement(segments: readonly string[]): "tabs" | "side" | null {
  const [first, second] = segments;
  if (first === undefined || first === "(auth)") return null;
  if (first === "(tabs)") return second === undefined || second === "index" ? null : "tabs";
  // Trip, navigate and (fix round 2) the chat header place their own.
  if (first === "trip") return null;
  return "side";
}

/**
 * The stored SOS as seen by `userId`: another account's record is never
 * shown or sent (rule 18 owner tagging), and nothing shows while signed out.
 */
export function sosForOwner(state: SosLocalState | null, userId: string | null): SosLocalState | null {
  if (!state || !userId || state.ownerId !== userId) return null;
  return state;
}

/** An SOS the driver should see as open: it defers gates and keeps location on. */
export function sosIsActive(state: SosLocalState | null): boolean {
  return state !== null && state.phase !== "refused";
}

// --- The outbox: what to send next (B6) -----------------------------------------

export type SosOutboxStep =
  | { kind: "none" }
  | { kind: "wait"; until: number }
  | { kind: "raise" }
  | { kind: "location" }
  | { kind: "cancel" };

/**
 * The next request the outbox should send at `now`. A cancel waits for the
 * raise to be accepted (it needs the SOS id); a cancel pending stops the
 * location sends.
 */
export function sosOutboxNext(state: SosLocalState | null, now: number): SosOutboxStep {
  if (!state || state.phase === "refused") return { kind: "none" };
  if (state.phase === "sending") {
    return state.nextRaiseAt <= now ? { kind: "raise" } : { kind: "wait", until: state.nextRaiseAt };
  }
  if (state.cancelRequested) {
    return state.nextCancelAt <= now ? { kind: "cancel" } : { kind: "wait", until: state.nextCancelAt };
  }
  const at = state.nextLocationAt ?? now;
  return at <= now ? { kind: "location" } : { kind: "wait", until: at };
}

/** Whether a location send needs a fresh fix (the raise can go without one). */
export function sosStepWantsFix(step: SosOutboxStep): step is { kind: "raise" } | { kind: "location" } {
  return step.kind === "raise" || step.kind === "location";
}

/** Records a newer fix; an older or invalid one is ignored. */
export function withFix(state: SosLocalState, fix: SosFix | null): SosLocalState {
  const valid = validFix(fix);
  if (!valid) return state;
  if (state.fix && state.fix.capturedAt >= valid.capturedAt) return state;
  return { ...state, fix: valid };
}

/**
 * POST /drivers/me/sos body: always the same sosRequestId; lat and lon
 * together or neither (one alone is a 400).
 */
export function raiseBody(state: SosLocalState, now: number): Record<string, unknown> {
  const body: Record<string, unknown> = { sentAt: new Date(now).toISOString() };
  if (state.requestId) body.sosRequestId = state.requestId;
  // A stale fix is left out: the server then uses the driver's last known
  // position, and the trail starts with the next fresh fix.
  const fix = sendableFix(state.fix, now);
  if (fix) {
    body.lat = fix.lat;
    body.lon = fix.lon;
    body.capturedAt = new Date(fix.capturedAt).toISOString();
    if (fix.accuracyM !== null) body.accuracyM = fix.accuracyM;
  }
  return body;
}

/**
 * A fix older than this is never sent: the server rejects points about 10
 * minutes old, so a stale point is dropped and a fresh one awaited.
 */
export const SOS_FIX_MAX_AGE_MS = 5 * 60_000;
/** The server refuses trail points captured over 60 s before the SOS (409). */
const TRAIL_BEFORE_TRIGGER_SLACK_MS = 30_000;

/** The fix if it is recent enough to send at `now`, else null. */
export function sendableFix(fix: SosFix | null, now: number): SosFix | null {
  if (!fix) return null;
  return now - fix.capturedAt <= SOS_FIX_MAX_AGE_MS ? fix : null;
}

/** What an open SOS says, on the page and aloud: it speaks of the location only when the office got one. */
export function sosSentBody(state: Pick<SosLocalState, "placeSent" | "requestId">): string {
  if (state.placeSent) return SOS_SENT_BODY;
  return state.requestId === null ? SOS_SENT_ELSEWHERE_BODY : SOS_SENT_NO_PLACE_BODY;
}

/**
 * POST /drivers/me/sos/:id/location body, or null without a fix to send: no
 * fix, one too old, or one captured before the SOS was raised (the server
 * answers those with 409 SOS_CLOSED, which must not close a live SOS).
 */
export function locationBody(state: SosLocalState, now: number): Record<string, unknown> | null {
  const fix = sendableFix(state.fix, now);
  if (!fix) return null;
  if (fix.capturedAt < state.triggeredAt - TRAIL_BEFORE_TRIGGER_SLACK_MS) return null;
  const body: Record<string, unknown> = {
    lat: fix.lat,
    lon: fix.lon,
    capturedAt: new Date(fix.capturedAt).toISOString(),
    sentAt: new Date(now).toISOString(),
  };
  if (fix.accuracyM !== null) body.accuracyM = fix.accuracyM;
  return body;
}

function serverSos(body: unknown): ServerSos | null {
  const sos = (body as { sos?: unknown } | null)?.sos as Partial<ServerSos> | null | undefined;
  if (!sos || !isFiniteNumber(sos.id) || typeof sos.status !== "string") return null;
  return { id: sos.id, status: sos.status, acknowledged: sos.acknowledged === true };
}

function isOpenStatus(status: string): boolean {
  return status === "open" || status === "reviewing";
}

/** Adopts the server's open SOS into the local record (id, acknowledged). */
function adoptOpen(state: SosLocalState, sos: ServerSos, now: number): SosLocalState {
  const opening = state.phase !== "open";
  return {
    ...state,
    phase: "open",
    sosId: sos.id,
    acknowledged: sos.acknowledged === true,
    raiseFailing: false,
    openedAt: opening ? now : state.openedAt,
    placeSent: state.placeSent || (opening && sendableFix(state.fix, now) !== null),
    // The raise carried its own point; with no fix, send one as soon as there is.
    nextLocationAt: opening
      ? sendableFix(state.fix, now)
        ? now + SOS_LOCATION_INTERVAL_MS
        : now
      : state.nextLocationAt,
  };
}

/** What happened, for the screen's announcement. */
export type SosEvent = "accepted" | "closed" | "refused" | "retry" | "updated" | "none";

export interface SosApplied {
  state: SosLocalState | null;
  event: SosEvent;
}

function retryRaise(state: SosLocalState, now: number, dropFix = false): SosApplied {
  return {
    state: {
      ...state,
      fix: dropFix ? null : state.fix,
      raiseAttempts: state.raiseAttempts + 1,
      nextRaiseAt: dropFix ? now : now + SOS_RAISE_RETRY_MS,
      raiseFailing: !dropFix,
    },
    event: "retry",
  };
}

/** The answer to POST /drivers/me/sos (A8). */
export function applyRaiseResult(state: SosLocalState, result: SosHttpResult, now: number): SosApplied {
  if (result.kind === "ok") {
    const sos = serverSos(result.body);
    if (!sos) return retryRaise(state, now);
    // On a replay of an older key the server names the driver's open SOS
    // when it is a different one (`currentOpen`): that is the one to follow,
    // whatever became of the replayed one.
    const current = serverSos({ sos: (result.body as { currentOpen?: unknown } | null)?.currentOpen });
    if (current && isOpenStatus(current.status)) return { state: adoptOpen(state, current, now), event: "accepted" };
    if (isOpenStatus(sos.status)) return { state: adoptOpen(state, sos, now), event: "accepted" };
    // This trigger's SOS was resolved and nothing is open: done.
    return { state: null, event: "closed" };
  }
  if (result.kind === "http") {
    // 403 (no driver profile, or a role that may not raise an SOS, with or
    // without a code) and a 401 that survived a forced token refresh (the
    // account is inactive or deleted; lib/sos-engine.ts refreshes and
    // resends once first): neither changes on a retry. Shown as an error.
    if (result.status === 403 || result.status === 401) {
      return { state: { ...state, phase: "refused", raiseFailing: false }, event: "refused" };
    }
    // Half a position or a bad fix: never let a bad point block the alert.
    // Send again at once without it (the server falls back to the last fix).
    if (result.status === 400 && state.fix) return retryRaise(state, now, true);
  }
  // No answer, 401 (the token refreshes), 408, 429, 5xx or anything else:
  // the same request id again in 15 s.
  return retryRaise(state, now);
}

/** The answer to POST /drivers/me/sos/:id/location (A9). */
export function applyLocationResult(state: SosLocalState, result: SosHttpResult, now: number): SosApplied {
  if (result.kind === "ok") {
    const sos = serverSos(result.body);
    if (sos && !isOpenStatus(sos.status)) return { state: null, event: "closed" };
    // A stale id is applied to the current open SOS: follow the server's id.
    const next = sos ? adoptOpen(state, sos, now) : state;
    const stored = (result.body as { stored?: unknown } | null)?.stored !== false;
    return {
      state: { ...next, placeSent: next.placeSent || stored, nextLocationAt: now + SOS_LOCATION_INTERVAL_MS },
      event: "updated",
    };
  }
  if (result.kind === "http") {
    // 409 SOS_CLOSED: this id is closed, stop sending for it. 404: the id is
    // unknown. (A point too old for its SOS is a 200 `stored: false`.) If
    // another SOS is open, the active poll adopts it.
    if (
      (result.status === 409 && result.code === "SOS_CLOSED") ||
      (result.status === 404 && result.code === "SOS_NOT_FOUND")
    ) {
      return { state: null, event: "closed" };
    }
    if (result.status === 429) {
      return { state: { ...state, nextLocationAt: now + SOS_LOCATION_BACKOFF_MS }, event: "retry" };
    }
    // The point itself was refused (too old, invalid): drop it, never resend it.
    if (result.status === 400 || result.status === 422) {
      return { state: { ...state, fix: null, nextLocationAt: now + SOS_LOCATION_RETRY_MS }, event: "retry" };
    }
  }
  return { state: { ...state, nextLocationAt: now + SOS_LOCATION_RETRY_MS }, event: "retry" };
}

/** The answer to POST /drivers/me/sos/:id/cancel. */
export function applyCancelResult(state: SosLocalState, result: SosHttpResult, now: number): SosApplied {
  const retry: SosApplied = { state: { ...state, nextCancelAt: now + SOS_CANCEL_RETRY_MS }, event: "retry" };
  // 200 (also an idempotent replay) or 409 SOS_CLOSED (the office closed it
  // first): done, but only for the SOS this phone holds. The cancel never
  // redirects, so another id means something is off: keep it, ask again.
  if (result.kind === "ok" || (result.kind === "http" && result.status === 409 && result.code === "SOS_CLOSED")) {
    const sos = serverSos(result.body);
    return sos && sos.id === state.sosId ? { state: null, event: "closed" } : retry;
  }
  // 404: this id is unknown to the server; there is nothing to cancel.
  if (result.kind === "http" && result.status === 404) return { state: null, event: "closed" };
  return retry;
}

/** "I'm safe" confirmed: the outbox sends the cancel (after the raise, if needed). */
export function requestSosCancel(state: SosLocalState, now: number): SosLocalState | null {
  // A refused SOS never reached the office: just forget it.
  if (state.phase === "refused") return null;
  if (state.cancelRequested) return state;
  return { ...state, cancelRequested: true, nextCancelAt: now };
}

/** Who closed an SOS, from the last state known before it closed: the office, unless "I'm safe" was confirmed. */
export function closedByOffice(before: Pick<SosLocalState, "cancelRequested"> | null): boolean {
  return before !== null && !before.cancelRequested;
}

/**
 * GET /drivers/me/sos/active, polled every 30 s and fetched at app start
 * (restore after a restart). `requestedAt` is when that request was sent:
 * a null answer clears an open SOS only if it was asked after the raise was
 * accepted, so an old poll landing late cannot close a new SOS.
 */
export function applyActivePoll(
  state: SosLocalState | null,
  poll: { sos: ServerSos | null; requestedAt: number },
  ownerId: string,
  now: number,
  tombstone: SosTombstone | null = null,
): SosApplied {
  const sos = poll.sos && isOpenStatus(poll.sos.status) ? poll.sos : null;
  if (!state) {
    if (!sos) return { state: null, event: "none" };
    // M1: a poll asked before this phone cleared its SOS, or one naming the
    // SOS it just cleared, is late news: never reopen it.
    if (tombstone && (poll.requestedAt < tombstone.clearedAt || sos.id === tombstone.sosId)) {
      return { state: null, event: "none" };
    }
    // Open on the server but not here (reinstall, cleared storage): restore it.
    const adopted: SosLocalState = {
      ...createSosState({ ownerId, requestId: "adopted", now, fix: null }),
      requestId: null,
    };
    return { state: adoptOpen(adopted, sos, now), event: "accepted" };
  }
  if (sos) {
    if (state.phase === "open" && state.sosId === sos.id && state.acknowledged === (sos.acknowledged === true)) {
      return { state, event: "none" };
    }
    // Fix round 2 (M1): a newer trigger never adopts the SOS this phone
    // just cleared, nor anything a poll learned before the clear.
    if (state.sosId !== sos.id && tombstone && (poll.requestedAt < tombstone.clearedAt || sos.id === tombstone.sosId)) {
      return { state, event: "none" };
    }
    // The raise landed but its answer was lost, or a newer id: adopt it.
    return { state: adoptOpen(state, sos, now), event: state.phase === "open" ? "updated" : "accepted" };
  }
  // Nothing open on the server.
  if (state.phase !== "open") return { state, event: "none" };
  if (state.openedAt === null || poll.requestedAt < state.openedAt) return { state, event: "none" };
  return { state: null, event: "closed" };
}

// --- The 3 s hold (Part 17) --------------------------------------------------------

export type HoldState =
  | { kind: "idle" }
  | { kind: "holding"; startedAt: number }
  /** Sent once; stays fired until released, so one hold sends one SOS. */
  | { kind: "fired" };

export type HoldEvent =
  | { type: "press_in"; now: number }
  | { type: "tick"; now: number }
  | { type: "release"; now: number };

export const HOLD_IDLE: HoldState = { kind: "idle" };

/**
 * The hold-to-send state machine. Letting go before 3 s cancels it; a held
 * finger fires exactly once. The caller sends the SOS on the transition into
 * "fired" (single flight).
 */
export function holdReducer(state: HoldState, event: HoldEvent): HoldState {
  switch (event.type) {
    case "press_in":
      return state.kind === "idle" ? { kind: "holding", startedAt: event.now } : state;
    case "tick":
      if (state.kind === "holding" && event.now - state.startedAt >= SOS_HOLD_MS) return { kind: "fired" };
      return state;
    case "release":
      // A release that arrives after the full 3 s (a late tick) still counts.
      if (state.kind === "holding" && event.now - state.startedAt >= SOS_HOLD_MS) return { kind: "fired" };
      return HOLD_IDLE;
  }
}

/** True when `next` is the moment the hold completed. */
export function holdJustFired(prev: HoldState, next: HoldState): boolean {
  return prev.kind !== "fired" && next.kind === "fired";
}

/**
 * What the SOS button does on a step (release 2, D10): a full hold sends; a
 * tap or an early release opens the SOS screen, which has the big button and
 * the instructions, so a tap is never silent. Only "fired" ever sends. With an
 * SOS active nothing is held (prev and next stay idle): a tap shows its screen.
 */
export function holdOutcome(prev: HoldState, next: HoldState, active: boolean): "fired" | "open_screen" | "none" {
  if (holdJustFired(prev, next)) return "fired";
  if (next.kind !== "idle") return "none";
  if (prev.kind === "holding") return "open_screen";
  return prev.kind === "idle" && active ? "open_screen" : "none";
}

/**
 * One step of the button: the state it is in next, and what it does. After a
 * release nothing is held, also when that release completed the hold.
 */
export function holdStep(
  prev: HoldState,
  event: HoldEvent,
  active: boolean,
): { state: HoldState; outcome: ReturnType<typeof holdOutcome> } {
  const next = holdReducer(prev, event);
  return { state: event.type === "release" ? HOLD_IDLE : next, outcome: holdOutcome(prev, next, active) };
}

/** Progress of the ring, 0..1. */
export function holdProgress(state: HoldState, now: number): number {
  if (state.kind === "fired") return 1;
  if (state.kind === "idle") return 0;
  return Math.max(0, Math.min(1, (now - state.startedAt) / SOS_HOLD_MS));
}

/** Whole seconds left while holding (for the haptic tick and the label). */
export function holdSecondsLeft(state: HoldState, now: number): number {
  if (state.kind !== "holding") return 0;
  return Math.max(0, Math.ceil((SOS_HOLD_MS - (now - state.startedAt)) / 1000));
}

// --- Fallbacks (Part 17) -------------------------------------------------------------

/** Whether the office number can get an SMS: a mobile (09...), not a landline. */
export function takesSms(phone: string | null): phone is string {
  return phone !== null && /^(0|\+63)9\d{9}$/.test(phone);
}

/** "MOVE SOS: <driver name>, <plate>, at https://maps.google.com/?q=<lat>,<lon>". */
export function sosSmsText(input: { driverName: string | null; plate: string | null; fix: SosFix | null }): string {
  const name = input.driverName?.trim() || "MOVE driver";
  const plate = input.plate?.trim() || "no plate";
  const where = input.fix
    ? `, at https://maps.google.com/?q=${input.fix.lat.toFixed(6)},${input.fix.lon.toFixed(6)}`
    : ", location unknown";
  return `MOVE SOS: ${name}, ${plate}${where}`;
}

/** An sms: link with the text filled in (iOS separates the body with `&`). */
export function sosSmsUrl(phone: string, text: string, platform: string): string {
  const sep = platform === "ios" ? "&" : "?";
  return `sms:${phone}${sep}body=${encodeURIComponent(text)}`;
}

/** Whether to offer "Send SMS instead": an office mobile number and no way through. */
export function showSmsFallback(input: {
  supportPhone: string | null;
  deviceOffline: boolean;
  state: SosLocalState | null;
}): boolean {
  if (!takesSms(input.supportPhone) || !input.state) return false;
  if (input.deviceOffline) return true;
  return input.state.phase === "sending" && input.state.raiseFailing;
}

/** Whether to show the "No signal — still trying" line. */
export function showNoSignal(input: { deviceOffline: boolean; state: SosLocalState | null }): boolean {
  if (!input.state || input.state.phase === "refused") return false;
  if (input.state.phase === "sending") return input.deviceOffline || input.state.raiseFailing;
  return input.deviceOffline;
}

/**
 * Whether "I'm safe" may be pressed (rule 16, B7): the SOS was raised or
 * confirmed open by the server during this app session. A record restored
 * from storage waits for the active poll.
 */
export function canCancelSos(input: { state: SosLocalState | null; confirmedThisSession: boolean }): boolean {
  if (!input.state || input.state.cancelRequested) return false;
  return input.confirmedThisSession;
}
