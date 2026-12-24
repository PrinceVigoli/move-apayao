/**
 * The question "A driver accepted, but from farther away": when it is asked,
 * what it says, how long is left, and what an answer means. Pure, so it is
 * unit tested with node:test.
 *
 * The server decides: with no answer in time the ride is kept. The app never
 * says "cancelled" before the server did.
 */
import type { ConfirmTripFareBody, ConfirmTripFareResponse, Trip } from "@workspace/api-client-react";
import { classifyCancelError } from "./cancel-reasons";
import { ANSWER_TIMEOUT_MS, answerWithin, isOfflineFailure } from "./offline-errors";
import { fareText, tripPollMs, tripStage } from "./trip-view";

type QuestionFields = Pick<Trip, "id" | "status" | "offerPending" | "fareConfirm">;

/** One name per question, or null when there is nothing to answer. */
export function fareQuestionKey(trip: QuestionFields | null | undefined): string | null {
  if (!trip || trip.fareConfirm?.status !== "pending") return null;
  if (!["accepted", "arrived"].includes(tripStage(trip))) return null;
  return `${trip.id}:${trip.fareConfirm.expiresAt}`;
}

/** The ride that can still get a question; 0 when there is none. */
export function fareWatchTripId(trips: readonly { id: number; status: string }[] | undefined): number {
  return trips?.find((trip) => ["requested", "matched", "accepted"].includes(trip.status))?.id ?? 0;
}

/** How often the watched ride is asked; false once it can get no question. */
export function fareWatchPollMs(trip: QuestionFields | undefined): number | false {
  if (!trip) return 3_000;
  return tripStage(trip) === "riding" ? false : tripPollMs(trip);
}

export interface FareQuestionView {
  title: string;
  why: string;
  estimate: string;
  newFare: string;
  keep: string;
  cancel: string;
}

export function fareQuestionView(
  trip: Pick<Trip, "fareConfirm" | "pickupLegKm" | "pickupLegApproximate" | "estimatedPickupLegKm">,
): FareQuestionView | null {
  const question = trip.fareConfirm;
  if (!question) return null;
  const away =
    typeof trip.pickupLegKm === "number"
      ? `${trip.pickupLegApproximate ? "about " : ""}${trip.pickupLegKm.toFixed(1)} km away`
      : null;
  const newFare = fareText(question.newFareAmount);
  return {
    title: "A driver accepted, but from farther away",
    why:
      trip.estimatedPickupLegKm === null
        ? `Your estimate did not include the driver's distance to you.${away ? ` This driver is ${away}.` : ""}`
        : `The nearby c-trike was busy, so a driver ${away ?? "farther away"} took your ride.`,
    estimate: fareText(question.estimateFareAmount),
    newFare,
    keep: `Keep ride · ${newFare}`,
    cancel: "Cancel, no charge",
  };
}

export interface FareDeadline {
  key: string;
  /** On the phone's running clock, in ms; never its date. */
  at: number;
}

/** The end of the question. For the same question it only ever moves closer. */
export function nextFareDeadline(
  current: FareDeadline | null,
  key: string,
  secondsLeft: number,
  nowMs: number,
): FareDeadline {
  const at = nowMs + Math.max(0, secondsLeft) * 1000;
  return { key, at: current?.key === key ? Math.min(current.at, at) : at };
}

export function secondsUntil(deadline: FareDeadline, nowMs: number): number {
  return Math.max(0, Math.ceil((deadline.at - nowMs) / 1000));
}

export type FareAnswer =
  | { kind: "kept"; trip: Trip }
  | { kind: "cancelled"; trip: Trip }
  /** Too late: the ride was kept. */
  | { kind: "closed"; message: string }
  /** Ask for the trip again. */
  | { kind: "changed"; message: string }
  | { kind: "failed"; message: string };

export async function sendFareAnswer(
  decision: ConfirmTripFareBody["decision"],
  send: (body: ConfirmTripFareBody) => Promise<Pick<ConfirmTripFareResponse, "trip" | "result">>,
  timeoutMs: number = ANSWER_TIMEOUT_MS,
): Promise<FareAnswer> {
  try {
    const { trip, result } = await answerWithin(send({ decision }), timeoutMs);
    return { kind: result, trip };
  } catch (error) {
    const { status, code } = classifyCancelError(error);
    if (status === 409 && code === "FARE_CONFIRM_CLOSED") {
      return { kind: "closed", message: "Time ran out, so the ride was kept." };
    }
    if (status === 409) {
      return { kind: "changed", message: "This trip already changed. Refresh and try again." };
    }
    return {
      kind: "failed",
      message: isOfflineFailure(error)
        ? "No signal. Your ride is kept unless you cancel in time."
        : "Could not send your answer. Please try again.",
    };
  }
}
