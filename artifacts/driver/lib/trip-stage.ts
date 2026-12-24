/**
 * What the driver does next in a trip: the one main button of each stage, the
 * wait for the passenger's OK on a higher fare, and what a refused Start
 * means. The server decides everything; this only picks what is shown.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import type { Trip, TripStatus } from "@workspace/api-client-react";
import { pesoText } from "./earnings-view";
import { offlineAwareErrorMessage } from "./offline-errors";
import { startRefusal } from "./old-server";
import { withinTime } from "./within-time";

export type TripMainAction =
  | "accept"
  | "wait_fare"
  | "navigate_pickup"
  | "arrive"
  | "start"
  | "navigate_dropoff"
  | "complete"
  | "none";

/** The pinned button. `near…`: within the arrival nudge's distance (lib/navigation.ts NUDGE_RADIUS_M). */
export function tripMainAction(input: {
  status: TripStatus;
  fareWaiting: boolean;
  nearPickup: boolean;
  nearDropoff: boolean;
}): TripMainAction {
  const { status, fareWaiting, nearPickup, nearDropoff } = input;
  if (status === "matched") return "accept";
  if (fareWaiting && (status === "accepted" || status === "arrived")) return "wait_fare";
  if (status === "accepted") return nearPickup ? "arrive" : "navigate_pickup";
  if (status === "arrived") return "start";
  if (status === "in_progress") return nearDropoff ? "complete" : "navigate_dropoff";
  return "none";
}

const SECOND = {
  navigate_pickup: "arrive",
  arrive: "navigate_pickup",
  start: "no_show",
  navigate_dropoff: "complete",
  complete: "navigate_dropoff",
  accept: "none",
  wait_fare: "none",
  none: "none",
} as const;

/** The other thing the driver may do at that stage, in the scroll area. */
export function tripSecondAction(main: TripMainAction): (typeof SECOND)[TripMainAction] {
  return SECOND[main];
}

// --- The passenger is asked about a higher fare ------------------------------------

export function fareWaitText(
  trip: { fareAmount?: number | null; fareConfirm?: { newFareAmount: number } | null },
  offline: boolean,
): { title: string; body: string } {
  const fare = trip.fareConfirm?.newFareAmount ?? trip.fareAmount;
  return {
    title: "Waiting for the passenger to OK the new fare",
    body: `${fare == null ? "" : `${pesoText(fare)} · `}${offline ? "No signal" : "This takes up to 30 seconds."}`,
  };
}

export const FARE_DECLINED_TITLE = "Ride cancelled";
export const FARE_DECLINED_MESSAGE =
  "The passenger did not OK the new fare. This does not count against you.";

/** By the question's own answer too: the server may keep a passenger's reason from the driver. */
export function fareDeclined(
  trip: Pick<Trip, "status" | "cancelReasonCode" | "fareConfirm"> | undefined,
): boolean {
  if (trip?.status !== "cancelled") return false;
  return trip.cancelReasonCode === "fare_change_declined" || trip.fareConfirm?.status === "declined";
}

// --- Accept, Arrived, Start and Finish -----------------------------------------------

const STEP_LIMITS = { sendMs: 12_000, readMs: 6_000 };
const TRIP_CHANGED_MESSAGE = "This trip already changed. Refresh and try again.";

/**
 * Sends an Accept, Arrived, Start or Finish. If it fails or gets no answer in time, the
 * trip is read again: the server may have done it, and then it counts as done.
 */
export async function sendTripStep(input: {
  send: () => Promise<unknown>;
  /** The status the screen has: its own poll may have seen the step done meanwhile. */
  known?: () => TripStatus | undefined;
  /** The trip's status now, or undefined when it cannot be read. */
  readAgain: () => Promise<TripStatus | undefined>;
  wanted: TripStatus;
  /** False for an answer that leaves no doubt. */
  reread?: (error: unknown) => boolean;
  limits?: { sendMs: number; readMs: number };
}): Promise<{ done: true } | { done: false; error: unknown; status: TripStatus | undefined }> {
  const limits = input.limits ?? STEP_LIMITS;
  try {
    await withinTime(input.send(), limits.sendMs);
    return { done: true };
  } catch (error) {
    const seen = () => input.known?.() === input.wanted;
    if (seen()) return { done: true };
    const again = input.reread?.(error) ?? true;
    const status = again ? await withinTime(input.readAgain(), limits.readMs).catch(() => undefined) : undefined;
    return status === input.wanted || seen() ? { done: true } : { done: false, error, status };
  }
}

/** Not for a refusal with a reason ("too far from the pickup"): the driver reads it at once. */
export function rereadAfterArrive(error: unknown): boolean {
  const e = error as { status?: unknown; data?: { code?: unknown } | null } | null;
  return !(e?.status === 409 && typeof e.data?.code === "string");
}

/** Why Arrived did not work. Null when the trip as read again went on without it: its screen tells. */
export function arriveFailure(error: unknown, status: TripStatus | undefined): string | null {
  if (status !== undefined && status !== "accepted") return null;
  // "Not ready for arrival" and it cannot be read: the server may have the arrival already.
  if (status === undefined && (error as { status?: unknown } | null)?.status === 400) return TRIP_CHANGED_MESSAGE;
  return offlineAwareErrorMessage(error, "Try again.");
}

/** Not for an old server's questions about the code, or "busy": nothing started then. */
export function rereadAfterStart(error: unknown, sentCode: boolean): boolean {
  const { kind } = startRefusal(error, sentCode);
  return kind === "refetch" || kind === "not_old_server";
}

export type StartFailure =
  /** An old server wants the passenger's code: its sheet, with why it asks again. */
  | { kind: "code"; message?: string }
  | { kind: "alert"; message: string }
  /** The trip as read again already shows why. */
  | { kind: "quiet" };

export function startFailure(
  error: unknown,
  /** `status`: the trip read again after the failure. `waitingShown`: it shows the wait for the fare OK. */
  { sentCode, status, waitingShown = false }: { sentCode: boolean; status: TripStatus | undefined; waitingShown?: boolean },
): StartFailure {
  const refusal = startRefusal(error, sentCode);
  if (refusal.kind === "ask_code") return { kind: "code" };
  if (refusal.kind === "wrong_code" || refusal.kind === "locked") return { kind: "code", message: refusal.message };
  if (refusal.kind === "busy") return { kind: "alert", message: refusal.message };
  const code = (error as { data?: { code?: unknown } | null } | null)?.data?.code;
  if (status === "cancelled" || status === "completed") return { kind: "quiet" };
  if (code === "FARE_CONFIRM_PENDING" && waitingShown) return { kind: "quiet" };
  return {
    kind: "alert",
    message: refusal.kind === "refetch" ? TRIP_CHANGED_MESSAGE : offlineAwareErrorMessage(error, "Try again."),
  };
}

export function collectCashText(fareAmount: number | null | undefined): string {
  return fareAmount == null ? "Collect the cash fare" : `Collect ${pesoText(fareAmount)} cash`;
}

/** The server already has this driver's rating: an earlier answer got lost on its way. */
export function alreadyRated(error: unknown): boolean {
  return (error as { status?: unknown } | null | undefined)?.status === 409;
}

/** Why Finish did not work, in the sheet. Null when the trip as read again is over: its screen tells. */
export function finishFailure(error: unknown, status: TripStatus | undefined): string | null {
  if (status !== undefined && status !== "in_progress") return null;
  return offlineAwareErrorMessage(error, "Could not finish the trip. Try again.");
}
