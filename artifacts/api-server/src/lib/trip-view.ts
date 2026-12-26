import type { Trip } from "@workspace/db";
import { cancelFieldsForViewer } from "./cancel-reasons";
import { REQUEST_TTL_MS } from "./dispatch";
import { POSITION_VISIBLE, PRE_ACCEPT } from "./trip-status";

/**
 * The one place that shapes a trip row for a viewer (release 2). Every answer
 * that holds a trip goes through `tripView`; no handler sends the raw row.
 *
 * While an offer is out the passenger must not learn who was asked: for them
 * the trip is still `requested`, with no driver, vehicle or offer times. The
 * same holds for a ride that ended before anyone accepted, also in history.
 */

export type TripViewer = "passenger" | "driver" | "admin";

export interface FareConfirmView {
  status: "pending" | "kept" | "declined";
  estimateFareAmount: number;
  newFareAmount: number;
  expiresAt: string;
  secondsLeft: number;
}

/** The passenger may not know the driver: an offer is out, or nobody ever accepted. */
export function offerHidden(trip: Pick<Trip, "status" | "acceptedAt">): boolean {
  return trip.status === "matched" || (trip.status === "cancelled" && trip.acceptedAt === null);
}

/**
 * Who the passenger may follow, and the status they are told (the tracking
 * stream): the driver of a ride that is going on, and nobody once it is over.
 */
export function passengerAssignment(trip: Pick<Trip, "status" | "acceptedAt" | "driverId" | "vehicleId">): {
  status: string;
  driverId: string | null;
  vehicleId: string | null;
} {
  const status = trip.status === "matched" ? "requested" : trip.status;
  if (!(POSITION_VISIBLE as readonly string[]).includes(trip.status)) return { status, driverId: null, vehicleId: null };
  return { status, driverId: trip.driverId, vehicleId: trip.vehicleId };
}

/** The passenger can still answer the fare question: the driver waits. */
export function fareQuestionOpen(
  trip: Pick<Trip, "status" | "fareConfirmStatus" | "fareConfirmExpiresAt">,
  now: Date,
): boolean {
  return (
    (trip.status === "accepted" || trip.status === "arrived") &&
    trip.fareConfirmStatus === "pending" &&
    trip.fareConfirmExpiresAt !== null &&
    trip.fareConfirmExpiresAt > now
  );
}

/** A stored `pending` that is no longer open means kept; nothing rewrites the row. */
function fareConfirmView(trip: Trip, now: Date): FareConfirmView | null {
  if (trip.fareConfirmStatus === null || trip.fareConfirmExpiresAt === null) return null;
  const open = fareQuestionOpen(trip, now);
  const newFareAmount = trip.fareAmount ?? 0;
  return {
    status: open ? "pending" : trip.fareConfirmStatus === "declined" ? "declined" : "kept",
    estimateFareAmount: trip.estimatedFareAmount ?? newFareAmount,
    newFareAmount,
    expiresAt: trip.fareConfirmExpiresAt.toISOString(),
    secondsLeft: open ? Math.ceil((trip.fareConfirmExpiresAt.getTime() - now.getTime()) / 1000) : 0,
  };
}

/** For the driver who is asked: a phone's own clock can be wrong. */
function offerSecondsLeft(trip: Trip, viewer: TripViewer, now: Date): number | null {
  if (viewer !== "driver" || trip.status !== "matched" || trip.offerExpiresAt === null) return null;
  return Math.max(0, Math.ceil((trip.offerExpiresAt.getTime() - now.getTime()) / 1000));
}

/** For the passenger, for as long as they are told `requested`: a phone's own clock can be wrong. */
function searchTime(
  trip: Trip,
  viewer: TripViewer,
  now: Date,
): { searchElapsedSeconds: number | null; searchLimitSeconds: number | null } {
  if (viewer !== "passenger" || !(PRE_ACCEPT as readonly string[]).includes(trip.status)) {
    return { searchElapsedSeconds: null, searchLimitSeconds: null };
  }
  return {
    searchElapsedSeconds: Math.max(0, Math.floor((now.getTime() - trip.createdAt.getTime()) / 1000)),
    searchLimitSeconds: REQUEST_TTL_MS / 1000,
  };
}

/** What the passenger wrote about the ride is for the office, not for the driver (privacy text, "Ratings and comments"). */
const RATING_FIELDS = ["driverRating", "driverRatingComment", "driverRatingTags"];

export function tripView<T extends Trip>(trip: T, viewer: TripViewer, now: Date = new Date()) {
  const { fareConfirmSupported: _supported, fareConfirmStatus: _status, fareConfirmExpiresAt: _expiresAt, ...row } =
    // The other party never sees free-text cancel details or blame (Part 23).
    cancelFieldsForViewer(trip, viewer);
  if (viewer === "driver") for (const field of RATING_FIELDS) delete (row as Record<string, unknown>)[field];
  const view = {
    ...row,
    // No pickup PIN since release 2. Old rows still hold one.
    pickupCode: null,
    offerPending: trip.status === "matched",
    offerSecondsLeft: offerSecondsLeft(trip, viewer, now),
    ...searchTime(trip, viewer, now),
    pickupLegApproximate: trip.pickupLegSource === "straight_line",
    fareConfirm: fareConfirmView(trip, now),
  };
  if (viewer !== "passenger" || !offerHidden(trip)) return view;
  return {
    ...view,
    ...passengerAssignment(trip),
    // Before Part 23 a driver could cancel an offer: the canceller is then the driver who was asked.
    cancelledBy: trip.cancelledBy === trip.driverId ? null : trip.cancelledBy,
    vehicleClass: null,
    matchedAt: null,
    offerExpiresAt: null,
    pickupLegKm: null,
    pickupLegSource: null,
    pickupLegApproximate: false,
    fareAmount: trip.estimatedFareAmount ?? trip.fareAmount,
  };
}

export type TripView = ReturnType<typeof tripView>;
