/**
 * The e-jeep driver's tap list: each tap ("+ 1", "− 1", a booked passenger,
 * "Arrived") is kept on the phone, shown at once, and sent in its own order
 * when there is signal. These are its rules; lib/run-taps-engine.ts saves and
 * sends.
 *
 * Undo works on the phone only: a tap waits 5 seconds before it is sent, and a
 * tap that was taken back is never sent. The tapId stays the same on every
 * try, so the server counts a person once.
 *
 * An old server has no address for "+ 1" and "− 1". Those taps stay here, are
 * skipped, and go when their trip ends (lib/old-server.ts).
 *
 * Pure (no React Native import) so it runs under node:test.
 */
import type {
  FixedLoopReservation,
  FixedLoopRun,
  FixedLoopRunLoad,
} from "@workspace/api-client-react";
import { checkInAlreadyDone, manifestLoad } from "./old-server";

export const TAP_STORE_KEY = "moveapayao.runTaps.v1";
/** A tap can be taken back this long, and is not sent before. */
export const UNDO_MS = 5_000;
/** The same button again this soon is one tap. */
export const BOUNCE_MS = 300;
/** No e-jeep passes two stops this quickly: the second "Arrived" was a double tap. */
export const ARRIVE_BOUNCE_MS = 2_000;
export const TAP_TIMEOUT_MS = 12_000;
export const RETRY_MS = [2_000, 5_000, 10_000, 30_000];
/** Taps that wait longer than this are told to the driver. */
export const WAITING_AFTER_MS = 10_000;
/** A trip never lasts this long, so a count an old server never took is useless by then. */
const HOP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SEATS = 19;

export type TapAction =
  | { kind: "on" }
  | { kind: "off"; reservationId?: number }
  | { kind: "board" | "no_show"; reservationId: number; name: string; places: number }
  | { kind: "arrive"; fromIndex: number; toName: string };

export type RunTap = { tapId: string; runId: number; at: number } & TapAction;

export type LostReason =
  | "run_ended"
  | "full"
  | "not_your_run"
  | "already_changed"
  | "already_booked"
  | "cancelled"
  | "other";

/** Taps the server refused. `count`: people for "full", else taps. */
export interface LostTaps {
  runId: number;
  reason: LostReason;
  count: number;
  /** The booked passenger, for "cancelled" and "already_booked". */
  name?: string;
}

export interface TapStore {
  v: 1;
  /** The driver this list belongs to. */
  owner: string;
  taps: RunTap[];
  lost: LostTaps[];
}

type Ticket = Pick<
  FixedLoopReservation,
  "id" | "status" | "seats" | "standing" | "pickupIndex" | "dropoffIndex"
>;

/** The parts of GET /fixed-loop/runs/{id}/manifest that count. */
export interface ManifestLike<T extends Ticket = Ticket> {
  run: Pick<FixedLoopRun, "currentStopIndex" | "status" | "stops">;
  reservations: T[];
  load?: FixedLoopRunLoad;
}

export const emptyTapStore = (owner: string): TapStore => ({ v: 1, owner, taps: [], lost: [] });

export const isHop = (tap: RunTap): boolean => tap.kind === "on" || tap.kind === "off";
const isCheckIn = (tap: RunTap) => tap.kind === "board" || tap.kind === "no_show";
const reservationOf = (tap: RunTap) => ("reservationId" in tap ? tap.reservationId : undefined);
const placesOf = (ticket: Ticket) => ticket.seats.length + ticket.standing.length;

// --- The list ----------------------------------------------------------------------------

/**
 * Adds a tap at the end. The same list comes back when the tap does not count:
 * a double tap, or something already waiting. `sent`: taps the server may
 * already have.
 */
export function addTap(store: TapStore, tap: RunTap, sent: ReadonlySet<string>): TapStore {
  const ofRun = store.taps.filter((other) => other.runId === tap.runId);
  if (tap.kind === "board" || tap.kind === "no_show") {
    const before = ofRun.filter((other) => isCheckIn(other) && reservationOf(other) === tap.reservationId).at(-1);
    if (before?.kind === tap.kind) return store;
    const kept = before && !sent.has(before.tapId) ? store.taps.filter((other) => other !== before) : store.taps;
    return { ...store, taps: [...kept, tap] };
  }
  const before = ofRun.filter((other) => other.kind === tap.kind && reservationOf(other) === reservationOf(tap)).at(-1);
  if (before) {
    const bounce = tap.kind === "arrive" ? ARRIVE_BOUNCE_MS : BOUNCE_MS;
    if (Math.abs(tap.at - before.at) < bounce) return store;
    if (tap.kind === "arrive" && before.kind === "arrive" && before.fromIndex === tap.fromIndex) return store;
  }
  return { ...store, taps: [...store.taps, tap] };
}

/** False for a tap from the future too: the phone's clock was set back. */
const canUndo = (tap: RunTap, now: number) => now >= tap.at && now - tap.at < UNDO_MS;

/** Takes back the newest tap of this trip, unless the server may have it or its time is over. */
export function undoLast(
  store: TapStore,
  runId: number,
  now: number,
  sent: ReadonlySet<string>,
): { store: TapStore; undone: RunTap | null } {
  const last = store.taps.filter((tap) => tap.runId === runId).at(-1);
  if (!last || sent.has(last.tapId) || !canUndo(last, now)) return { store, undone: null };
  return { store: { ...store, taps: store.taps.filter((tap) => tap !== last) }, undone: last };
}

/** What the Undo bar shows: the newest tap, joined with the same taps just before it ("3 hopped on"). */
export function undoOffer(
  taps: readonly RunTap[],
  runId: number,
  now: number,
  sent: ReadonlySet<string>,
): { tap: RunTap; count: number } | null {
  const ofRun = taps.filter((tap) => tap.runId === runId);
  const last = ofRun.at(-1);
  if (!last) return null;
  let count = 0;
  for (const tap of ofRun.reverse()) {
    if (tap.kind !== last.kind || sent.has(tap.tapId) || !canUndo(tap, now)) break;
    count += 1;
  }
  return count > 0 ? { tap: last, count } : null;
}

/**
 * The first tap that is not skipped, or how long it still waits for Undo.
 * Later taps never overtake it. `flush`: do not wait. Null: nothing to send.
 */
export function nextToSend(
  taps: readonly RunTap[],
  now: number,
  flush: boolean,
  skips: (tap: RunTap) => boolean,
): { tap: RunTap } | { waitMs: number } | null {
  const tap = taps.find((other) => !skips(other));
  if (!tap) return null;
  return flush || !canUndo(tap, now) ? { tap } : { waitMs: UNDO_MS - (now - tap.at) };
}

/** Old server: hop counts go without a word when their trip ends. */
export function forgetHops(
  store: TapStore,
  now: number,
  trip: (runId: number) => { sendsHops: boolean; ended: boolean },
): TapStore {
  const taps = store.taps.filter((tap) => {
    if (!isHop(tap)) return true;
    const { sendsHops, ended } = trip(tap.runId);
    return sendsHops || !(ended || now - tap.at > HOP_MAX_AGE_MS);
  });
  return taps.length === store.taps.length ? store : { ...store, taps };
}

/**
 * How many taps are not sent yet, once one of them has been waiting too long:
 * the newest are counted too, so the number is what the driver tapped. The
 * skipped ones are never told. A tap from the future waits too: the phone's
 * clock was set back after it.
 */
export function waitingTaps(taps: readonly RunTap[], now: number, skips: (tap: RunTap) => boolean): number {
  const unsent = taps.filter((tap) => !skips(tap));
  return unsent.some((tap) => Math.abs(now - tap.at) > WAITING_AFTER_MS) ? unsent.length : 0;
}

/** When Undo ends or the waiting line starts, so the screen is drawn again then. */
export function nextChangeMs(taps: readonly RunTap[], now: number): number | null {
  const waits = taps
    .flatMap((tap) => [tap.at + UNDO_MS - now, tap.at + WAITING_AFTER_MS + 1 - now])
    .filter((ms) => ms > 0);
  return waits.length > 0 ? Math.min(...waits) : null;
}

const tapWord = (count: number) => (count === 1 ? "1 tap" : `${count} taps`);

export function waitingText(count: number): string {
  return `${tapWord(count)} saved. ${count === 1 ? "It" : "They"} will send when the signal is back.`;
}

export function lostText({ reason, count, name }: LostTaps): string {
  const notSaved = `${tapWord(count)} could not be saved.`;
  switch (reason) {
    case "full":
      return `No place left. ${count === 1 ? "1 person was" : `${count} people were`} not counted.`;
    case "run_ended":
      return `${notSaved} The trip had already ended.`;
    case "not_your_run":
      return `${notSaved} This trip is not yours any more.`;
    case "already_changed":
      return `${notSaved} The trip had already changed.`;
    case "cancelled":
      return `${name || "This passenger"} cancelled this booking.`;
    case "already_booked":
      return `${name || "This passenger"} already has another place on this trip.`;
    default:
      return notSaved;
  }
}

// --- Saved on the phone --------------------------------------------------------------------

function isTap(value: unknown): value is RunTap {
  const tap = value as Partial<Record<string, unknown>> | null;
  if (typeof tap?.tapId !== "string" || typeof tap.runId !== "number" || typeof tap.at !== "number") return false;
  switch (tap.kind) {
    case "on":
      return true;
    case "off":
      return tap.reservationId === undefined || typeof tap.reservationId === "number";
    case "board":
    case "no_show":
      return typeof tap.reservationId === "number" && typeof tap.name === "string" && typeof tap.places === "number";
    case "arrive":
      return typeof tap.fromIndex === "number" && typeof tap.toName === "string";
    default:
      return false;
  }
}

function isLost(value: unknown): value is LostTaps {
  const lost = value as Partial<LostTaps> | null;
  return typeof lost?.runId === "number" && typeof lost.reason === "string" && typeof lost.count === "number";
}

/** The saved list if it belongs to `owner`, else null. One broken tap does not lose the others. */
export function parseTapStore(raw: string | null, owner: string): TapStore | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<TapStore> | null;
    if (saved?.v !== 1 || saved.owner !== owner) return null;
    const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
    return { v: 1, owner, taps: list(saved.taps).filter(isTap), lost: list(saved.lost).filter(isLost) };
  } catch {
    return null;
  }
}

// --- What the screen shows -------------------------------------------------------------------

export interface RunProjection<T extends Ticket = Ticket> {
  currentStopIndex: number;
  status: FixedLoopRun["status"];
  load: FixedLoopRunLoad;
  reservations: T[];
  /** Taps the server has not confirmed yet. */
  pendingCount: number;
}

/** One place of a booking is empty again; the booking is done with its last one. */
function withoutOnePlace<T extends Ticket>(ticket: T): T {
  const standing = ticket.standing.slice(0, -1);
  const seats = ticket.standing.length > 0 ? ticket.seats : ticket.seats.slice(0, -1);
  return seats.length + standing.length > 0 ? { ...ticket, seats, standing } : { ...ticket, status: "completed" };
}

/**
 * The trip as it will be once `taps` have arrived. It starts from the server's
 * own count, or from the passenger list on an old server, and refuses what the
 * server would refuse. A check-in or "Arrived" that the server already has
 * changes nothing.
 */
export function projectRun<T extends Ticket>(m: ManifestLike<T>, taps: readonly RunTap[]): RunProjection<T> {
  const start = manifestLoad(m);
  let { currentStopIndex, status } = m.run;
  let reservations = m.reservations;
  if (taps.length === 0) return { currentStopIndex, status, load: start, reservations, pendingCount: 0 };

  let { onBoard, seated, standing, booked, carried } = start;
  let free = start.placesFree;
  const last = m.run.stops.length - 1;
  const replace = (id: number, change: (ticket: T) => T) => {
    reservations = reservations.map((ticket) => (ticket.id === id ? change(ticket) : ticket));
  };
  /** Whether this booking keeps its places on the stretch after stop `at`. */
  const holds = (ticket: T, at: number) =>
    ticket.status === "confirmed" && ticket.pickupIndex <= at && at < ticket.dropoffIndex;

  for (const tap of taps) {
    if (tap.kind === "on") {
      if (free <= 0) continue;
      if (seated < SEATS) seated += 1;
      else standing += 1;
      onBoard += 1;
      carried += 1;
      free -= 1;
    } else if (tap.kind === "off") {
      const ticket = reservations.find((other) => other.id === tap.reservationId);
      // An old server lets riders off by itself at their stop: this one is counted already.
      if (onBoard === 0 || (m.load === undefined && ticket && ticket.status !== "boarded")) continue;
      if (standing > 0) standing -= 1;
      else seated = Math.max(0, seated - 1);
      onBoard -= 1;
      free += 1;
      if (ticket?.status === "boarded") replace(ticket.id, withoutOnePlace);
    } else if (tap.kind === "arrive") {
      if (tap.fromIndex !== currentStopIndex || status === "completed") continue;
      const next = currentStopIndex + 1;
      if (next >= last) {
        status = "completed";
        currentStopIndex = last;
        onBoard = seated = standing = booked = 0;
        free = start.capacity;
        reservations = reservations.map((ticket) =>
          ticket.status === "boarded"
            ? { ...ticket, status: "completed" }
            : ticket.status === "confirmed"
              ? { ...ticket, status: "no_show" }
              : ticket,
        );
        continue;
      }
      for (const ticket of reservations) {
        free += (holds(ticket, currentStopIndex) ? placesOf(ticket) : 0) - (holds(ticket, next) ? placesOf(ticket) : 0);
      }
      currentStopIndex = next;
      // An updated server keeps them on board until "− 1"; an old one lets them off here.
      if (m.load === undefined) {
        reservations = reservations.map((ticket) => {
          if (ticket.status !== "boarded" || ticket.dropoffIndex > next) return ticket;
          // Never below nobody: "− 1" may have counted this rider off already.
          onBoard = Math.max(0, onBoard - placesOf(ticket));
          seated = Math.max(0, seated - ticket.seats.length);
          standing = Math.max(0, standing - ticket.standing.length);
          free += placesOf(ticket);
          return { ...ticket, status: "completed" };
        });
      }
    } else {
      const ticket = reservations.find((other) => other.id === tap.reservationId);
      if (!ticket) continue;
      const places = placesOf(ticket);
      const held = holds(ticket, currentStopIndex);
      if (tap.kind === "no_show") {
        if (ticket.status !== "confirmed") continue;
        booked -= places;
        if (held) free += places;
      } else {
        if (ticket.status !== "confirmed" && ticket.status !== "no_show") continue;
        if (ticket.status === "confirmed") booked -= places;
        if (!held) free -= places;
        onBoard += places;
        seated += ticket.seats.length;
        standing += ticket.standing.length;
        carried += places;
      }
      replace(ticket.id, (other) => ({ ...other, status: tap.kind === "board" ? "boarded" : "no_show" }));
    }
  }
  const { capacity } = start;
  onBoard = Math.max(0, onBoard);
  const placesFree = Math.max(0, Math.min(free, capacity - onBoard));
  return {
    currentStopIndex,
    status,
    load: {
      onBoard,
      seated: Math.max(0, seated),
      standing: Math.max(0, standing),
      booked: Math.max(0, booked),
      capacity,
      placesFree,
      full: placesFree === 0,
      carried,
    },
    reservations,
    pendingCount: taps.length,
  };
}

// --- What an answer means ---------------------------------------------------------------------

export type SendOutcome =
  | { outcome: "ok" }
  /** Keep the tap and send it again; `afterMs`: not sooner, the server says. */
  | { outcome: "retry"; afterMs?: number }
  /** The server does not count hops yet: keep the tap, and skip it. */
  | { outcome: "old_server" }
  /** Read the trip, then ask again with it. */
  | { outcome: "read_again" }
  /** `restOfRun`: the other taps of this trip cannot be saved either. */
  | { outcome: "drop"; reason: LostReason; restOfRun?: true };

type Failure = {
  status?: unknown;
  data?: unknown;
  headers?: { get?: (name: string) => string | null };
} | null;

const drop = (reason: LostReason): SendOutcome => ({ outcome: "drop", reason });
const RUN_ENDED: SendOutcome = { outcome: "drop", reason: "run_ended", restOfRun: true };

/** What to do with a tap that was not accepted. `fresh`: the trip, read after a 409. */
export function outcomeOf(tap: RunTap, error: unknown, fresh?: ManifestLike): SendOutcome {
  const failure = error as Failure;
  const status = typeof failure?.status === "number" ? failure.status : 0;
  if (status < 400 || status >= 500 || status === 401 || status === 408 || status === 429) {
    const seconds = Number(failure?.headers?.get?.("Retry-After") ?? 0);
    return seconds > 0 ? { outcome: "retry", afterMs: seconds * 1000 } : { outcome: "retry" };
  }
  const body = typeof failure?.data === "object" ? (failure.data as { code?: unknown } | null) : null;
  if (status === 404 && isHop(tap) && !body?.code) return { outcome: "old_server" };
  // Every refusal from MOVE is JSON. Anything else is, for example, a Wi-Fi sign-in page.
  if (!body) return { outcome: "retry" };
  // An old trip is still the driver's, it is only over: its passengers are no longer shown.
  if (status === 403) return body.code === "RUN_TOO_OLD" ? RUN_ENDED : { outcome: "drop", reason: "not_your_run", restOfRun: true };
  if (status !== 409) return drop("other");

  if (body.code === "FULL") return drop("full");
  if (isHop(tap)) return body.code === "RUN_NOT_ACTIVE" ? RUN_ENDED : drop("already_changed");
  if (body.code === "ALREADY_BOOKED") return drop("already_booked");
  // An earlier try may have arrived, only its answer did not.
  if (!fresh) return { outcome: "read_again" };
  const ended = fresh.run.status === "completed" || fresh.run.status === "cancelled";
  if (tap.kind === "arrive") {
    if (fresh.run.currentStopIndex > tap.fromIndex || fresh.run.status === "completed") return { outcome: "ok" };
    return ended ? RUN_ENDED : drop("already_changed");
  }
  if (tap.kind !== "board" && tap.kind !== "no_show") return drop("already_changed");
  const ticket = fresh.reservations.find((other) => other.id === tap.reservationId);
  if (checkInAlreadyDone(tap.kind, ticket?.status)) return { outcome: "ok" };
  if (ended) return RUN_ENDED;
  return drop(ticket?.status === "cancelled" ? "cancelled" : "already_changed");
}

export const retryDelayMs = (failures: number): number => RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];

/** The part of a good answer that is written into the saved trip. */
export type TapAnswer =
  | { load: FixedLoopRunLoad }
  | { ticket: FixedLoopReservation }
  | { run: FixedLoopRun };

/** Null: not about this tap, so it is no answer. A Wi-Fi sign-in page also comes with status 200. */
export function checkedAnswer(tap: RunTap, raw: unknown): TapAnswer | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { tapId, load, reservation, run } = raw as {
    tapId?: unknown;
    load?: FixedLoopRunLoad;
    reservation?: FixedLoopReservation;
    run?: FixedLoopRun;
  };
  if (isHop(tap)) return tapId === tap.tapId && load ? { load } : null;
  if (tap.kind === "arrive") return run?.id === tap.runId ? { run } : null;
  return reservation && reservation.id === reservationOf(tap) ? { ticket: reservation } : null;
}

/**
 * The saved trip with the answer in it, so nothing jumps when the tap leaves
 * the list. A trip without the server's own count never gets one here: that is
 * how an old server is known. `before`: the trip as it was before this tap; a
 * newer one may have it already.
 */
export function withAnswer<M extends ManifestLike<FixedLoopReservation>>(m: M, tap: RunTap, answer: TapAnswer, before: M = m): M {
  if ("load" in answer) {
    const rider = projectRun(before, [tap]).reservations.find((ticket) => ticket.id === reservationOf(tap));
    return {
      ...m,
      load: answer.load,
      reservations: rider ? m.reservations.map((ticket) => (ticket.id === rider.id ? rider : ticket)) : m.reservations,
    };
  }
  const { reservations, load, currentStopIndex, status } = projectRun(m, [tap]);
  const counted = m.load === undefined ? {} : { load };
  if ("run" in answer) return { ...m, ...counted, reservations, run: answer.run };
  // Only the list has the passenger's name; the answer to a check-in does not.
  const answered = (listed: FixedLoopReservation): FixedLoopReservation => {
    const passengerName = answer.ticket.passengerName ?? listed.passengerName;
    return passengerName == null ? answer.ticket : { ...answer.ticket, passengerName };
  };
  return {
    ...m,
    ...counted,
    run: { ...m.run, currentStopIndex, status },
    reservations: reservations.map((ticket) => (ticket.id === answer.ticket.id ? answered(ticket) : ticket)),
  };
}

/**
 * The list after the answer to `tap`. `skips`: counts an old server never
 * takes; they go with their trip, but are not told as lost.
 */
export function settleTap(
  store: TapStore,
  tap: RunTap,
  result: Extract<SendOutcome, { outcome: "ok" | "drop" }>,
  skips: (tap: RunTap) => boolean,
): TapStore {
  const goes = (other: RunTap) =>
    other.tapId === tap.tapId || (result.outcome === "drop" && !!result.restOfRun && other.runId === tap.runId);
  const taps = store.taps.filter((other) => !goes(other));
  if (result.outcome === "ok") return { ...store, taps };

  const { reason } = result;
  const refused = store.taps.filter((other) => goes(other) && (other.tapId === tap.tapId || !skips(other)));
  const count = reason === "full" && "places" in tap ? tap.places : refused.length;
  const name = (reason === "cancelled" || reason === "already_booked") && "name" in tap ? tap.name : undefined;
  const same = store.lost.find((other) => other.runId === tap.runId && other.reason === reason && other.name === name);
  const lost = same
    ? store.lost.map((other) => (other === same ? { ...same, count: same.count + count } : other))
    : [...store.lost, { runId: tap.runId, reason, count, ...(name === undefined ? {} : { name }) }];
  return { ...store, taps, lost };
}

