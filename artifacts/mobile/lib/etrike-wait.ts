/**
 * Pure helpers for "I'm waiting" on an e-trike route: the place that is sent,
 * the wait's state and copy, the idempotency key reused when a tap is
 * retried, how a failed create is shown, moving a wait, and what is said when
 * a wait ends. Unit tested with node:test.
 */
import type {
  CreateEtrikeWaitBody,
  EtrikeConflictResponseOptionsItem,
  EtrikeWait,
} from "@workspace/api-client-react";
import { offlineAwareErrorMessage } from "./offline-errors";
import type { LatLon } from "./route-point";
import { distanceMeters } from "./terminal-pickup";

export const WAIT_COPY = {
  served: "An e-trike reached your stop",
  servedSpot: "An e-trike reached your spot",
  expired: "Your wait ended after 20 minutes",
  gone: "Your wait has ended",
  cancelled: "Wait cancelled",
  seen: "The driver can see you're waiting",
  noDriver: "You're waiting. A driver sees it when one comes online.",
} as const;

const CREATE_WAIT_FALLBACK = "Could not save your wait. Try again.";
/** Without news, a wait is over this long after its 20 minutes. */
const ENDED_AFTER_MS = 60_000;

/** Where they wait: at a stop, or at a point on the road before `nextStopId`. */
export type WaitPlace =
  | { kind: "stop"; stopId: number }
  | (LatLon & { kind: "spot"; nextStopId: number; label: string });

export function placeOfWait(wait: Pick<EtrikeWait, "stopId" | "spot">): WaitPlace {
  return wait.spot
    ? { kind: "spot", lat: wait.spot.lat, lon: wait.spot.lon, nextStopId: wait.stopId, label: wait.spot.label }
    : { kind: "stop", stopId: wait.stopId };
}

const placeKey = (place: WaitPlace): string =>
  place.kind === "stop" ? `stop ${place.stopId}` : `spot ${place.lat} ${place.lon} ${place.nextStopId}`;

/** The server puts a spot on its own line, so the wait's spot can be a few steps from the one that was sent. */
const SAME_SPOT_M = 15;

export function samePlace(a: WaitPlace | null, b: WaitPlace | null): boolean {
  if (!a || !b) return false;
  if (a.kind === "spot" && b.kind === "spot") {
    return a.nextStopId === b.nextStopId && distanceMeters(a, b) <= SAME_SPOT_M;
  }
  return placeKey(a) === placeKey(b);
}

/** "At Plaza", or "Between Plaza and School". */
export function placeText(place: WaitPlace, stopName: (stopId: number) => string | undefined): string {
  if (place.kind === "stop") return `At ${stopName(place.stopId) ?? "your stop"}`;
  return place.label.charAt(0).toUpperCase() + place.label.slice(1);
}

/** A spot or a stop, never both: the server refuses that. */
export function waitBody(routeId: number, place: WaitPlace, clientRequestId: string): CreateEtrikeWaitBody {
  return place.kind === "stop"
    ? { routeId, stopId: place.stopId, clientRequestId }
    : { routeId, spot: { lat: place.lat, lon: place.lon, nextStopId: place.nextStopId }, clientRequestId };
}

export interface EtrikeWaitView {
  state: "none" | "waiting" | "served" | "expired" | "cancelled" | "other_route";
  /** While a wait is live. */
  title: string | null;
  text: string | null;
  /** When the wait ends, for a line of its own. Only while it is live on this route. */
  ends?: string;
  canStartWait: boolean;
  canCancel: boolean;
}

/**
 * "Your wait ends in 20 min": the words say what ends, or the time reads as the
 * time until an e-trike comes. Never more than the wait is long, by the
 * server's own two times: the phone's clock can run behind, and a page reads it
 * only every few seconds.
 */
export function waitEndsText(wait: Pick<EtrikeWait, "createdAt" | "expiresAt">, nowMs: number): string {
  const minutes = (Date.parse(wait.expiresAt) - Math.max(nowMs, Date.parse(wait.createdAt))) / 60_000;
  return `Your wait ends in ${minutes < 1 ? "less than 1" : Math.round(minutes)} min`;
}

/** Long after its 20 minutes a wait is over, also when no answer says so. */
const statusNow = (wait: EtrikeWait, nowMs: number, fresh = false): EtrikeWait["status"] =>
  !fresh && wait.status === "waiting" && nowMs - Date.parse(wait.expiresAt) > ENDED_AFTER_MS ? "expired" : wait.status;

/** A wait goes on, on this route, at a place it still has. */
export function waitsHere(
  wait: EtrikeWait | null,
  routeId: number,
  stops: readonly { id: number }[],
  nowMs: number,
  fresh: boolean,
): boolean {
  if (!wait || wait.routeId !== routeId || statusNow(wait, nowMs, fresh) !== "waiting") return false;
  return !!wait.spot || stops.some((stop) => stop.id === wait.stopId);
}

/**
 * Whether the page showed a live wait and no answer has said yet how it ended.
 * The server says that for two minutes after the end; a phone can sleep longer,
 * and then the wait is just gone. `was`: the same before this answer or time.
 */
export function waitEndUnknown(was: boolean, wait: EtrikeWait | null, nowMs: number, fresh: boolean): boolean {
  if (!wait) return was;
  return wait.status === "waiting" && (was || statusNow(wait, nowMs, fresh) === "waiting");
}

/**
 * The wait card for route `routeId`. A live wait on another route blocks a
 * new wait here; an ended wait on another route is ignored.
 */
export function etrikeWaitView(
  wait: EtrikeWait | null,
  routeId: number,
  stopName: (stopId: number) => string | undefined,
  nowMs: number,
  more: {
    /** The name of the route of `wait`. */
    routeName?: string;
    /** Known for sure: no e-trike is on this route now. */
    noDriver?: boolean;
    /** The server just gave this wait, so its status is right even when the phone's clock is wrong. */
    fresh?: boolean;
    /** The wait this page showed is gone, and nothing says how it ended (`waitEndUnknown`). */
    gone?: boolean;
  } = {},
): EtrikeWaitView {
  const status = wait && statusNow(wait, nowMs, more.fresh);
  if (!wait || !status || (wait.routeId !== routeId && status !== "waiting")) {
    return { state: "none", title: null, text: more.gone ? WAIT_COPY.gone : null, canStartWait: true, canCancel: false };
  }
  if (wait.routeId !== routeId) {
    const title = `You are waiting on ${more.routeName ?? "another e-trike route"}.`;
    return { state: "other_route", title, text: null, canStartWait: false, canCancel: true };
  }
  if (status === "waiting") {
    return {
      state: "waiting",
      title: more.noDriver ? WAIT_COPY.noDriver : WAIT_COPY.seen,
      text: placeText(placeOfWait(wait), stopName),
      ends: waitEndsText(wait, nowMs),
      canStartWait: false,
      canCancel: true,
    };
  }
  const text = status === "served" ? servedText(wait) : WAIT_COPY[status];
  return { state: status, title: null, text, canStartWait: true, canCancel: false };
}

const servedText = (wait: EtrikeWait): string => (wait.spot ? WAIT_COPY.servedSpot : WAIT_COPY.served);

export interface WaitRequest {
  place: string;
  id: string;
}

/**
 * The `clientRequestId` for an "I'm waiting" tap. A retry at the same place
 * (after a timeout or while offline) reuses the id, so the server returns the
 * same wait instead of refusing a second one; another stop, a moved dot or
 * the other direction gets a new id.
 */
export function waitRequestId(
  current: WaitRequest | null,
  routeId: number,
  place: WaitPlace,
  makeId: () => string,
): WaitRequest {
  const key = `${routeId} ${placeKey(place)}`;
  return current?.place === key ? current : { place: key, id: makeId() };
}

export type CreateWaitFailure =
  | { kind: "already_waiting"; wait: EtrikeWait }
  | { kind: "active_trip" }
  /** The road passes that point in more than one direction. */
  | { kind: "direction"; options: EtrikeConflictResponseOptionsItem[] }
  | { kind: "too_far"; nearest: LatLon }
  | { kind: "no_road_line" }
  | { kind: "stop_gone" }
  | { kind: "error"; message: string };

/**
 * How a failed `POST /etrike/waits` is shown. The error has the `ApiError`
 * shape (`status`, `data`). A 409 `ALREADY_WAITING` carries the live wait,
 * which the screen shows instead of an error.
 */
export function createWaitFailure(error: unknown): CreateWaitFailure {
  const e = error as {
    status?: unknown;
    data?: { code?: unknown; wait?: unknown; options?: unknown; nearest?: Partial<LatLon> } | null;
  } | null;
  const { code, wait, options, nearest } = e?.data ?? {};
  if (e?.status === 409) {
    if (code === "ALREADY_WAITING" && wait && typeof wait === "object") {
      return { kind: "already_waiting", wait: wait as EtrikeWait };
    }
    if (code === "ACTIVE_TRIP") return { kind: "active_trip" };
    if (code === "DIRECTION_NEEDED" && Array.isArray(options) && options.length > 0) {
      return { kind: "direction", options: options as EtrikeConflictResponseOptionsItem[] };
    }
    if (code === "TOO_FAR_FROM_ROUTE" && Number.isFinite(nearest?.lat) && Number.isFinite(nearest?.lon)) {
      return { kind: "too_far", nearest: nearest as LatLon };
    }
    if (code === "NO_ROAD_LINE") return { kind: "no_road_line" };
  }
  if (e?.status === 404 && code === "STOP_NOT_FOUND") return { kind: "stop_gone" };
  return { kind: "error", message: offlineAwareErrorMessage(error, CREATE_WAIT_FALLBACK) };
}

export type MovedWait =
  | { kind: "moved"; wait: EtrikeWait }
  /** The old wait may still be live, so no new one was asked for. */
  | { kind: "kept"; error: unknown }
  /** The old wait is over and there is no new one. */
  | { kind: "ended"; old: EtrikeWait; error: unknown };

/** One wait at a time: ends the old one, then starts the new one. */
export async function moveWait(
  cancel: () => Promise<EtrikeWait>,
  create: () => Promise<EtrikeWait>,
): Promise<MovedWait> {
  let old: EtrikeWait;
  try {
    old = await cancel();
  } catch (error) {
    return { kind: "kept", error };
  }
  try {
    return { kind: "moved", wait: await create() };
  } catch (error) {
    return { kind: "ended", old, error };
  }
}

/**
 * The text to announce when the same wait leaves `waiting` as served or
 * expired. A cancel is the passenger's own action (or a c-trike booking), so
 * it is not announced.
 */
export function waitAnnouncement(prev: EtrikeWait | null, next: EtrikeWait | null): string | null {
  if (!prev || !next || prev.id !== next.id) return null;
  if (prev.status !== "waiting") return null;
  if (next.status === "served") return servedText(next);
  if (next.status === "expired") return WAIT_COPY.expired;
  return null;
}
