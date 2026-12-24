/**
 * Pure helpers for "I'm waiting" on an e-trike route: the wait card's state
 * and copy, the idempotency key reused when a tap is retried, how a failed
 * create is shown, and the one-time announcement when a wait ends. Generated
 * types are imported as types only, so it is unit tested with node:test.
 */
import type { EtrikeWait } from "@workspace/api-client-react";
import { offlineAwareErrorMessage } from "./offline-errors";

export const WAIT_COPY = {
  served: "An e-trike reached your stop",
  expired: "Your wait ended after 20 minutes",
  cancelled: "Wait cancelled",
  otherRoute: "You are waiting on another e-trike route.",
} as const;

const CREATE_WAIT_FALLBACK = "Could not save your wait. Try again.";

export interface EtrikeWaitView {
  state: "none" | "waiting" | "served" | "expired" | "cancelled" | "other_route";
  text: string | null;
  canStartWait: boolean;
  canCancel: boolean;
}

/** Whole minutes left on a wait, rounded up and never below 1. */
export function minutesLeft(expiresAt: string, nowMs: number): number {
  return Math.max(1, Math.ceil((Date.parse(expiresAt) - nowMs) / 60_000));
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
): EtrikeWaitView {
  if (!wait || (wait.routeId !== routeId && wait.status !== "waiting")) {
    return { state: "none", text: null, canStartWait: true, canCancel: false };
  }
  if (wait.routeId !== routeId) {
    return { state: "other_route", text: WAIT_COPY.otherRoute, canStartWait: false, canCancel: false };
  }
  if (wait.status === "waiting") {
    const stop = stopName(wait.stopId) ?? "your stop";
    return {
      state: "waiting",
      text: `Waiting at ${stop} · ${minutesLeft(wait.expiresAt, nowMs)} min left`,
      canStartWait: false,
      canCancel: true,
    };
  }
  return { state: wait.status, text: WAIT_COPY[wait.status], canStartWait: true, canCancel: false };
}

/**
 * The `clientRequestId` for an "I'm waiting" tap. A retry at the same stop
 * (after a timeout or while offline) reuses the id, so the server returns the
 * same wait instead of refusing a second one; another stop gets a new id.
 */
export function waitRequestId(
  current: { stopId: number; id: string } | null,
  stopId: number,
  makeId: () => string,
): { stopId: number; id: string } {
  if (current && current.stopId === stopId) return current;
  return { stopId, id: makeId() };
}

export type CreateWaitFailure =
  | { kind: "already_waiting"; wait: EtrikeWait }
  | { kind: "active_trip" }
  | { kind: "error"; message: string };

/**
 * How a failed `POST /etrike/waits` is shown. The error has the `ApiError`
 * shape (`status`, `data`). A 409 `ALREADY_WAITING` carries the live wait,
 * which the screen shows instead of an error.
 */
export function createWaitFailure(error: unknown): CreateWaitFailure {
  const e = error as { status?: unknown; data?: { code?: unknown; wait?: unknown } | null } | null;
  if (e?.status === 409) {
    const code = e.data?.code;
    const wait = e.data?.wait;
    if (code === "ALREADY_WAITING" && wait && typeof wait === "object") {
      return { kind: "already_waiting", wait: wait as EtrikeWait };
    }
    if (code === "ACTIVE_TRIP") return { kind: "active_trip" };
  }
  return { kind: "error", message: offlineAwareErrorMessage(error, CREATE_WAIT_FALLBACK) };
}

/**
 * The text to announce when the same wait leaves `waiting` as served or
 * expired. A cancel is the passenger's own action (or a c-trike booking), so
 * it is not announced.
 */
export function waitAnnouncement(prev: EtrikeWait | null, next: EtrikeWait | null): string | null {
  if (!prev || !next || prev.id !== next.id) return null;
  if (prev.status !== "waiting") return null;
  if (next.status === "served") return WAIT_COPY.served;
  if (next.status === "expired") return WAIT_COPY.expired;
  return null;
}
