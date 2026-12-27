/**
 * Pure rules for the Trike Driver Home: the nearest-terminal queue card, the
 * walk-up trip (elapsed time, fare entry) and the offer countdown (Part 11,
 * Task 26). Kept free of React Native imports so it can be unit tested with
 * node:test.
 *
 * Rule 16: the card's inputs are the session-latched query data (see
 * lib/session-latch.ts). `undefined` means "not fetched this session yet",
 * and no action is offered on it.
 */

import { distanceMeters } from "./cancel-reasons";

/** Matches the server's walk-up passenger count check (1-6). */
export const WALK_UP_PASSENGER_COUNTS = [1, 2, 3, 4, 5, 6] as const;

/** Matches CompleteWalkUpTripBody.fare's maximum in the OpenAPI spec. */
export const FARE_MAX = 10_000;

/** How often the card re-reads the place in the queue (Part 11). */
export const QUEUE_POLL_MS = 15_000;

/** How often the terminals and their lines are read, while the driver is in none. */
export const TERMINALS_POLL_MS = 30_000;

/** How often the open walk-up is read online: it starts and ends by the driver's own taps, which ask as well. */
export const WALK_UP_POLL_MS = 60_000;

/**
 * After a read that failed, soon again: "No signal" goes with the next answer.
 * Off duty too: no ride requests are asked for then, so this finds a dead line.
 */
export const walkUpPollMs = (status: string, online: boolean): number =>
  status === "error" || !online ? QUEUE_POLL_MS : WALK_UP_POLL_MS;

/** Legacy offer length (an older server's 30 s), used only when a trip carries no offerExpiresAt. */
export const LEGACY_OFFER_TTL_MS = 30_000;

export const OUTSIDE_RADIUS_HINT = "Move inside the terminal area to join the queue.";

export interface TerminalLike {
  id: number;
  name: string;
  distanceM: number | null;
  insideRadius: boolean;
  waitingCount: number;
}

export interface QueueStateLike {
  queue: {
    terminal: { id: number; name: string };
    place: number;
    waitingCount: number;
  } | null;
}

export interface QueueCardInput {
  online: boolean;
  /** Nearest first, as the server sorts them. Undefined until fetched this session. */
  terminals: readonly TerminalLike[] | undefined;
  /** Undefined until fetched this session. */
  queue: QueueStateLike | undefined;
  /** Undefined until the current walk-up was fetched this session. */
  walkUpOpen: boolean | undefined;
  hasActiveTrip: boolean;
}

export type QueueCardState =
  | { kind: "hidden" }
  | { kind: "loading" }
  | { kind: "no_terminal" }
  | { kind: "queued"; terminalName: string; place: number; label: string }
  | {
      kind: "nearest";
      terminal: TerminalLike;
      /** The next ones, nearest first. */
      others: TerminalLike[];
      distanceLabel: string;
      canJoin: boolean;
      hint: string | null;
    };

/** How many terminals the details list after the nearest one. */
const OTHERS_SHOWN = 3;

const IN_QUEUE = "In queue · ";

export function queueLabel(place: number, waitingCount: number): string {
  return `${IN_QUEUE}#${place} of ${Math.max(place, waitingCount)}`;
}

export function queueCardState(input: QueueCardInput): QueueCardState {
  if (!input.online) return { kind: "hidden" };
  if (input.queue === undefined) return { kind: "loading" };
  const queued = input.queue.queue;
  if (queued) {
    return {
      kind: "queued",
      terminalName: queued.terminal.name,
      place: queued.place,
      label: queueLabel(queued.place, queued.waitingCount),
    };
  }
  if (input.terminals === undefined) return { kind: "loading" };
  const nearest = input.terminals[0];
  if (!nearest) return { kind: "no_terminal" };
  const busy = input.walkUpOpen !== false || input.hasActiveTrip;
  let hint: string | null = null;
  if (!nearest.insideRadius) hint = OUTSIDE_RADIUS_HINT;
  else if (input.walkUpOpen === true) hint = "Finish your walk-up trip to join the queue.";
  else if (input.hasActiveTrip) hint = "Finish your current trip to join the queue.";
  return {
    kind: "nearest",
    terminal: nearest,
    others: input.terminals.slice(1, 1 + OTHERS_SHOWN),
    distanceLabel: formatDistance(nearest.distanceM),
    canJoin: nearest.insideRadius && !busy,
    hint,
  };
}

/**
 * The terminals from where the phone is now, nearest first, by the server's
 * rule: how far, and inside or not. So a moving driver need not ask again.
 * Without a position, as the server sent them (from the last one it has).
 */
export function terminalsFrom<T extends TerminalLike & { lat: number; lon: number; radiusM: number }>(
  terminals: readonly T[] | undefined,
  here: { lat: number; lon: number } | null,
): readonly T[] | undefined {
  if (!terminals || !here) return terminals;
  return terminals
    .map((terminal) => ({ terminal, meters: distanceMeters(here, terminal) }))
    .sort((a, b) => a.meters - b.meters)
    .map(({ terminal, meters }) => ({
      ...terminal,
      distanceM: Math.round(meters),
      insideRadius: meters <= terminal.radiusM,
    }));
}

export function driversInLine(count: number): string {
  if (count === 0) return "No drivers in line";
  return `${count} ${count === 1 ? "driver" : "drivers"} in line`;
}

/** Under the name of another terminal: "4.2 km · No drivers in line". */
export function terminalLine(terminal: TerminalLike): string {
  const line = driversInLine(terminal.waitingCount);
  return terminal.distanceM === null ? line : `${formatDistance(terminal.distanceM)} · ${line}`;
}

/** The strip above Home's main button. `offline`: the phone has no signal. */
export function terminalStrip(card: QueueCardState, offline: boolean): { label: string; value: string } | null {
  switch (card.kind) {
    case "hidden":
      return null;
    case "queued":
      return { label: "IN QUEUE", value: `${card.terminalName} · ${card.label.slice(IN_QUEUE.length)}` };
    case "loading":
      return { label: "NEAREST TERMINAL", value: offline ? "No signal" : "Loading…" };
    case "no_terminal":
      return { label: "NEAREST TERMINAL", value: "None open right now" };
    case "nearest": {
      const { name, distanceM, waitingCount } = card.terminal;
      if (card.canJoin) {
        return { label: "NEAREST TERMINAL", value: `You are at ${name} · ${driversInLine(waitingCount)}` };
      }
      return { label: "NEAREST TERMINAL", value: distanceM === null ? name : `${name} · ${card.distanceLabel}` };
    }
  }
}

/** Home's big button: open work first, else the online switch. */
export function trikeHomeMain(work: { tripId: number | undefined; walkUp: boolean }): "trip" | "walk_up" | "switch" {
  if (work.tripId !== undefined) return "trip";
  return work.walkUp ? "walk_up" : "switch";
}

export type TrikeHomeNotice =
  | "offer"
  | "paid"
  | "error"
  | "location_off"
  | "offline_blocked"
  | "queue_dropped"
  | "always_location"
  | "ring_off"
  | "no_position";

/**
 * The one notice over the map. What the driver can lose now comes first, then
 * the fare just received, for some seconds. The two about phone settings stay
 * until fixed, so they come last.
 */
export function trikeHomeNotice(input: {
  offer: boolean;
  /** A ride was just finished. */
  paid: boolean;
  error: boolean;
  locationOff: boolean;
  offlineBlocked: boolean;
  queueDropped: boolean;
  needsAlwaysLocation: boolean;
  isOnline: boolean;
  positionKnown: boolean;
}): TrikeHomeNotice | null {
  if (input.offer) return "offer";
  if (input.paid) return "paid";
  if (input.error) return "error";
  if (input.locationOff) return "location_off";
  if (input.offlineBlocked) return "offline_blocked";
  if (input.queueDropped) return "queue_dropped";
  if (input.needsAlwaysLocation) return "always_location";
  if (input.isOnline) return "ring_off";
  return input.positionKnown ? null : "no_position";
}

/**
 * A short, neutral notice when the driver's place disappears without them
 * leaving (offer_timeout, out_of_radius, location_stale, terminal_closed...).
 * Quiet when the driver left on purpose, or took a trip or walk-up.
 */
export function queueDropNotice(args: {
  prev: QueueStateLike | undefined;
  next: QueueStateLike | undefined;
  intentional: boolean;
  hasActiveWork: boolean;
}): string | null {
  const before = args.prev?.queue;
  if (!before || args.next === undefined || args.next.queue !== null) return null;
  if (args.intentional || args.hasActiveWork) return null;
  return `You're no longer in the queue at ${before.terminal.name}.`;
}

/**
 * The second line of the online button: what is happening, or what keeps ride
 * requests away. Null while a ride or a walk-up trip is open.
 */
export function onlineButtonLine(input: {
  /** The change is being sent. */
  busy: boolean;
  /** The button shows "Online". */
  on: boolean;
  /** The shift runs. After an app start it is brought back later than `on` says. */
  isOnline: boolean;
  workOpen: boolean;
  locationOff: boolean;
  noSignal: boolean;
}): string | null {
  if (input.busy) return "One moment…";
  if (!input.on) return "Start receiving ride requests";
  if (input.workOpen) return null;
  if (input.locationOff) return "Turn on Location to get requests";
  if (input.noSignal) return "No signal. Requests can't reach you.";
  return input.isOnline ? "Waiting for ride requests" : "One moment…";
}

/**
 * What is asked before a driver in a terminal line goes offline; null when
 * there is nothing to ask, or not any more: then the question goes by itself.
 */
export function goOfflineQuestion(input: {
  /** The online button was tapped. */
  asked: boolean;
  /** Still online, and no trip keeps the driver online. */
  canEnd: boolean;
  /** A ride request waits: nothing may cover it. */
  request: boolean;
  /** Home is in front. */
  inFront: boolean;
  card: QueueCardState;
}): string | null {
  const { asked, canEnd, request, inFront, card } = input;
  if (!asked || !canEnd || request || !inFront || card.kind !== "queued") return null;
  return `You are #${card.place} in line at ${card.terminalName}. You will lose your place.`;
}

/**
 * Why the Go offline toggle is blocked: the trip wording for a trip (alone or
 * with a walk-up), the walk-up wording when only a walk-up is open.
 */
export function offlineBlockedMessage(work: { trip: boolean; walkUp: boolean }): string {
  if (!work.trip && work.walkUp) return "Finish the walk-up trip before going offline.";
  return "Finish your active trip before going offline.";
}

/**
 * Whether the walk-up trip on screen is over: finished or cancelled here, on
 * another phone, or by a request whose answer was lost. `next` is undefined
 * while it is not known.
 */
export function walkUpEnded(prevId: number | null, nextId: number | null | undefined): boolean {
  return prevId !== null && nextId !== undefined && nextId !== prevId;
}

export function formatDistance(meters: number | null): string {
  if (meters === null || !Number.isFinite(meters)) return "Distance unknown";
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatElapsed(startedAt: string, now: number): string {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return "--:--";
  const total = Math.max(0, Math.floor((now - start) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${ss}`;
  return `${m}:${ss}`;
}

export type FareParse = { ok: true; value: number } | { ok: false; error: string };

/** Peso amount: digits with up to 2 decimals, an optional ₱ sign and commas. */
export function parseFare(text: string): FareParse {
  const cleaned = text.replace(/[₱,\s]/g, "").replace(/^PHP/i, "");
  if (cleaned === "") return { ok: false, error: "Enter the fare you collected." };
  if (cleaned.startsWith("-")) return { ok: false, error: "The fare cannot be negative." };
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return { ok: false, error: "Enter the fare in pesos, for example 30 or 45.50." };
  }
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return { ok: false, error: "Enter the fare in pesos, for example 30 or 45.50." };
  if (value > FARE_MAX) return { ok: false, error: `The fare can be at most ₱${FARE_MAX.toLocaleString("en-US")}.` };
  return { ok: true, value };
}

/**
 * Seconds left on a trip offer, from the server's own expiry (30 s for a
 * terminal offer, 30 s for a nearest offer; the server picks per offer mode).
 * Capped at the offer's length (expiry minus matchedAt, both server times) so
 * a device clock running behind never shows extra time.
 */
export function offerSecondsLeft(
  trip: { offerExpiresAt?: string | null; matchedAt?: string | null },
  now: number,
): number {
  const matched = trip.matchedAt ? Date.parse(trip.matchedAt) : NaN;
  let expires = trip.offerExpiresAt ? Date.parse(trip.offerExpiresAt) : NaN;
  if (!Number.isFinite(expires) && Number.isFinite(matched)) expires = matched + LEGACY_OFFER_TTL_MS;
  if (!Number.isFinite(expires)) return 0;
  let left = expires - now;
  if (Number.isFinite(matched) && expires > matched) left = Math.min(left, expires - matched);
  return Math.max(0, Math.ceil(left / 1000));
}

/** RFC 4122 version 4 UUID. `random` returns [0, 1); injectable for tests. */
export function uuidV4(random: () => number = Math.random): string {
  const bytes = Array.from({ length: 16 }, () => Math.floor(random() * 256) & 0xff);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The walk-up start's idempotency key (rule 6), bound to the passenger count
 * it was made for. The server replays a known clientRequestId whatever the
 * body says, so a key must never be reused for a different count.
 */
export interface WalkUpRequestKey {
  id: string;
  passengers: number;
}

/** The key to send for this tap: the kept one if it is for the same count, else a new one. */
export function walkUpRequestKey(
  current: WalkUpRequestKey | null,
  passengers: number,
  mint: () => string = uuidV4,
): WalkUpRequestKey {
  if (current && current.passengers === passengers) return current;
  return { id: mint(), passengers };
}

/**
 * What to keep after a start attempt, or a Close of the picker:
 * - "success" or "rejected" (a definitive server answer): nothing;
 * - "unknown" (offline or network failure; the request may have landed):
 *   the same key, so the retry is a replay;
 * - "closed": nothing, unless a request is still in flight.
 */
export function walkUpKeyAfter(
  current: WalkUpRequestKey | null,
  outcome: "success" | "rejected" | "unknown" | "closed",
  inFlight = false,
): WalkUpRequestKey | null {
  if (outcome === "unknown") return current;
  if (outcome === "closed" && inFlight) return current;
  return null;
}

/** The HTTP status of a generated-client ApiError, else null (network failure etc.). */
export function httpStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

/**
 * One in-flight request per action key (rule 7). `run` returns undefined
 * without calling `fn` while the same key is still running.
 */
export function createSingleFlight() {
  const running = new Set<string>();
  return {
    isRunning(key: string): boolean {
      return running.has(key);
    },
    async run<T>(key: string, fn: () => Promise<T>): Promise<T | undefined> {
      if (running.has(key)) return undefined;
      running.add(key);
      try {
        return await fn();
      } finally {
        running.delete(key);
      }
    },
  };
}
