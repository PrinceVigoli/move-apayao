/**
 * Trip chat rules that exist only in the Trike Driver app (Part 26):
 *
 * - the typing lock while moving ("Pull over to type — quick replies still
 *   work"), with jitter filtering and hysteresis;
 * - what a new passenger message shows on the navigation screen's banner,
 *   what the screen reader announces and what voice guidance says;
 * - where tapping a chat push goes, decided only after the trip was fetched
 *   and found to be this driver's (rule 16).
 *
 * Plain TypeScript with no React Native imports so it can be unit tested with
 * node:test.
 */
import { CHAT_QUERY_STATUSES, type ChatMessage } from "./chat-core";
import { messageText, splitLinks } from "./chat-copy";

// --- Typing lock while moving -------------------------------------------------

/** Part 26: the text box is disabled while the fresh speed is above this. */
export const TYPING_LOCK_KMH = 10;
/** Hysteresis: once locked, the speed must fall below this to start unlocking. */
export const TYPING_UNLOCK_KMH = 6;
/** …and stay there this long, so a stop-and-go crawl doesn't flicker the box. */
export const TYPING_UNLOCK_HOLD_MS = 4_000;
/** Jitter filter: this many fresh fixes in a row above the limit lock it. */
export const TYPING_LOCK_CONFIRM_FIXES = 2;
/** A speed older than this is not "fresh" (the screen's watch delivers ~1 fix/s). */
export const SPEED_FRESH_MS = 10_000;
/** A fix stamped this far ahead of the phone clock still counts (clock drift). */
const FUTURE_SKEW_MS = 5_000;
/** A fix rougher than this: its speed isn't trusted (position jumps fake speed). */
const SPEED_MAX_ACCURACY_M = 100;
/** Part 26: "while the trip is accepted or in_progress". */
export const TYPING_LOCK_STATUSES: readonly string[] = ["accepted", "in_progress"];

export type SpeedFreshness = "fresh" | "stale" | "none";

/**
 * The spec rule on one reading: typing is refused only when the latest fresh
 * speed is above 10 km/h. An unknown or stale speed does not lock (the spec
 * locks on a fresh speed only); nextTypingLock adds the jitter filter and the
 * hysteresis on top.
 */
export function canTypeWhileMoving(speedKmh: number | null, freshness: SpeedFreshness): boolean {
  return !(freshness === "fresh" && speedKmh !== null && speedKmh > TYPING_LOCK_KMH);
}

export interface SpeedFix {
  /** m/s from the device; null, negative (iOS) or non-finite when unknown. */
  speedMps: number | null;
  /** The fix's own timestamp (ms). */
  atMs: number;
  accuracyM?: number | null;
}

/** The fix's speed in km/h (null when unknown or untrustworthy) and how fresh it is. */
export function speedReading(
  fix: SpeedFix | null,
  nowMs: number,
): { speedKmh: number | null; freshness: SpeedFreshness } {
  if (!fix) return { speedKmh: null, freshness: "none" };
  const age = nowMs - fix.atMs;
  const fresh = Number.isFinite(age) && age <= SPEED_FRESH_MS && age >= -FUTURE_SKEW_MS;
  const s = fix.speedMps;
  const acc = fix.accuracyM;
  const trusted = !(typeof acc === "number" && Number.isFinite(acc) && acc > SPEED_MAX_ACCURACY_M);
  const speedKmh = typeof s === "number" && Number.isFinite(s) && s >= 0 && trusted ? s * 3.6 : null;
  return { speedKmh, freshness: fresh ? "fresh" : "stale" };
}

export interface TypingLockState {
  locked: boolean;
  /** Consecutive distinct fixes above the limit (jitter filter). */
  fastStreak: number;
  /** When the slow spell that will unlock started (hysteresis), or null. */
  slowSinceMs: number | null;
  /** The last fix counted, so a timer re-evaluation never counts it twice. */
  lastFixAtMs: number | null;
}

export const INITIAL_TYPING_LOCK: TypingLockState = {
  locked: false,
  fastStreak: 0,
  slowSinceMs: null,
  lastFixAtMs: null,
};

/**
 * One step of the typing lock. Call it on every fix and on a 1 s timer (so a
 * fix that goes stale is noticed). Rules:
 * - Only while the trip (as fetched this session) is accepted or in_progress.
 * - Locks after TYPING_LOCK_CONFIRM_FIXES distinct fresh fixes above 10 km/h:
 *   one GPS spike at a standstill doesn't lock the box.
 * - Once locked, a speed between 6 and 10 km/h keeps it locked (crawling in
 *   traffic is still driving). It unlocks after the speed has been below
 *   6 km/h, unknown or stale for TYPING_UNLOCK_HOLD_MS; a faster reading in
 *   between restarts that wait.
 */
export function nextTypingLock(
  state: TypingLockState,
  input: { status: string | null | undefined; fix: SpeedFix | null; nowMs: number },
): TypingLockState {
  if (!input.status || !TYPING_LOCK_STATUSES.includes(input.status)) return INITIAL_TYPING_LOCK;
  const { speedKmh, freshness } = speedReading(input.fix, input.nowMs);
  const newFix = input.fix !== null && input.fix.atMs !== state.lastFixAtMs;
  const lastFixAtMs = input.fix?.atMs ?? state.lastFixAtMs;
  let { locked, fastStreak, slowSinceMs } = state;

  if (!canTypeWhileMoving(speedKmh, freshness)) {
    if (newFix) fastStreak += 1;
    slowSinceMs = null;
    if (fastStreak >= TYPING_LOCK_CONFIRM_FIXES) locked = true;
    return { locked, fastStreak, slowSinceMs, lastFixAtMs };
  }

  if (newFix || freshness !== "fresh") fastStreak = 0;
  if (!locked) return { locked, fastStreak, slowSinceMs: null, lastFixAtMs };
  const crawling = freshness === "fresh" && speedKmh !== null && speedKmh >= TYPING_UNLOCK_KMH;
  if (crawling) return { locked, fastStreak, slowSinceMs: null, lastFixAtMs };
  const since = slowSinceMs ?? input.nowMs;
  if (input.nowMs - since >= TYPING_UNLOCK_HOLD_MS) {
    return { locked: false, fastStreak: 0, slowSinceMs: null, lastFixAtMs };
  }
  return { locked, fastStreak, slowSinceMs: since, lastFixAtMs };
}

// --- New passenger messages: banner, announcement, speech -----------------------

/** Texts longer than this are shown on the banner but not spoken. */
export const CHAT_SPEAK_MAX_CHARS = 100;
/** How long the navigation screen's message banner stays up. */
export const NAV_CHAT_BANNER_MS = 8_000;

/**
 * New messages from the passenger since `pointer`. The first call (pointer
 * null) only sets the pointer: history and a chat loaded from the cache are
 * never announced. Removed messages and the driver's own don't count.
 */
export function chatArrivals<M extends ChatMessage>(
  pointer: number | null,
  messages: readonly M[],
): { pointer: number; arrivals: M[] } {
  let newestOther = 0;
  for (const m of messages) if (!m.mine && m.id > newestOther) newestOther = m.id;
  if (pointer === null) return { pointer: newestOther, arrivals: [] };
  const arrivals = messages
    .filter((m) => !m.mine && m.kind !== "deleted" && m.id > pointer)
    .sort((a, b) => a.id - b.id);
  return { pointer: Math.max(pointer, newestOther), arrivals };
}

/** Quick replies and short plain texts (no link) are spoken; nothing else. */
export function isSpeakable(message: ChatMessage): boolean {
  if (message.kind === "quick_reply") return true;
  if (message.kind !== "text" || !message.body) return false;
  const body = message.body.trim();
  if (!body || [...body].length > CHAT_SPEAK_MAX_CHARS) return false;
  return splitLinks(body).every((s) => s.url === null);
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * What to show and say for new passenger messages: the navigation screen's
 * banner, the screen reader's polite announcement, and the voice line (spoken
 * only when voice guidance is on; null when the message isn't spoken). A
 * burst, such as a backfill after a reconnect, is one summary, never a storm.
 */
export function arrivalNotice(
  arrivals: readonly ChatMessage[],
): { banner: string; announcement: string; speech: string | null } | null {
  if (arrivals.length === 0) return null;
  if (arrivals.length > 1) {
    const text = `${arrivals.length} new messages from your passenger`;
    return { banner: text, announcement: text, speech: text };
  }
  const m = arrivals[0]!;
  if (m.kind === "location") {
    const text = "Passenger shared their location";
    return { banner: text, announcement: text, speech: null };
  }
  const text = oneLine(messageText(m));
  return {
    banner: `Passenger: ${text}`,
    announcement: `Passenger says: ${text}`,
    speech: isSpeakable(m) ? `Passenger says: ${text}` : null,
  };
}

// --- Chat push tap ----------------------------------------------------------------

export type ChatPushTarget =
  | { kind: "chat"; route: string }
  | { kind: "trip"; route: string }
  | { kind: "not_yours" }
  | { kind: "ignore" };

/**
 * Where tapping a chat push goes, decided from the trip fetched just now
 * (rule 16), never from the push alone:
 * - this driver's trip with a chat → the chat;
 * - this driver's trip at the offer stage → the trip screen;
 * - another driver's trip (rematched away), or no signed-in user → nothing;
 * - the trip couldn't be fetched (offline) → the trip screen, which loads it
 *   itself and offers nothing from saved data;
 * - the E-Jeep build has no chat → nothing.
 */
export function chatPushTarget(input: {
  variant: "ejeep" | "trike";
  tripId: number;
  trip: { driverId?: string | null; status: string } | null;
  myUserId: string | null;
}): ChatPushTarget {
  if (input.variant !== "trike") return { kind: "ignore" };
  if (!input.trip) return { kind: "trip", route: `/trip/${input.tripId}` };
  if (!input.myUserId || !input.trip.driverId || input.trip.driverId !== input.myUserId) {
    return { kind: "not_yours" };
  }
  if (CHAT_QUERY_STATUSES.includes(input.trip.status)) {
    return { kind: "chat", route: `/trip/${input.tripId}/chat` };
  }
  return { kind: "trip", route: `/trip/${input.tripId}` };
}
