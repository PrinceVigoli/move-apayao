import { and, eq, inArray, sql } from "drizzle-orm";
import { db, tripsTable, type Trip } from "@workspace/db";
import { FARE_CANCEL_REASON } from "./cancel-reasons";
import { withDriverLock } from "./driver-lock";
import { restoreQueueEntry } from "./terminal-queue-db";
import { afterTripCancelled, fareQuestionOpenSql } from "./trip-cancel";

/**
 * The passenger's answer to "keep this ride at the new fare?" (release 2,
 * contract 3.3). The question opens when a driver accepts at more than 10
 * pesos over the estimate, for 30 seconds of database time. No answer keeps
 * the ride: nothing rewrites the row, a `pending` past its end means kept.
 */

export type FareDecision = "keep" | "cancel";

export type ConfirmFareResult =
  | {
      kind: "answered";
      trip: Trip;
      result: "kept" | "cancelled";
      /** The same answer already held. */
      replay: boolean;
      /** Post-commit side effects of a cancel. Never throws. */
      after?: () => Promise<void>;
    }
  | { kind: "error"; status: 403 | 404 | 409; body: { error: string; code?: string } };

const TRIP_CHANGED: ConfirmFareResult = {
  kind: "error",
  status: 409,
  body: { error: "This trip already changed. Refresh and try again.", code: "TRIP_CHANGED" },
};
const FARE_CONFIRM_CLOSED: ConfirmFareResult = {
  kind: "error",
  status: 409,
  body: { error: "Time ran out, so the ride was kept.", code: "FARE_CONFIRM_CLOSED" },
};

/** The answer for a trip whose question is not open any more. */
function closedAnswer(trip: Trip, decision: FareDecision): ConfirmFareResult {
  if (trip.status === "cancelled") {
    return decision === "cancel" && trip.fareConfirmStatus === "declined"
      ? { kind: "answered", trip, result: "cancelled", replay: true }
      : TRIP_CHANGED;
  }
  if (trip.fareConfirmStatus === null || trip.status === "completed") return TRIP_CHANGED;
  return decision === "keep" ? { kind: "answered", trip, result: "kept", replay: true } : FARE_CONFIRM_CLOSED;
}

/**
 * Keeps the ride, or cancels it for free: the cancel counts against nobody and
 * the driver gets their terminal place back when they can. One conditional
 * UPDATE decides against Start, the other answer and a normal cancel.
 */
export async function confirmFare(tripId: number, userId: string, decision: FareDecision): Promise<ConfirmFareResult> {
  const [trip] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId));
  if (!trip) return { kind: "error", status: 404, body: { error: "Trip not found" } };
  if (trip.passengerId !== userId) return { kind: "error", status: 403, body: { error: "Forbidden" } };
  // Only an accepted ride is ever asked about; its driver never changes.
  const driverId = trip.driverId;
  if (trip.fareConfirmStatus === null || !driverId) return TRIP_CHANGED;

  return db.transaction(async (trx): Promise<ConfirmFareResult> => {
    await withDriverLock(trx, driverId);
    const [updated] = await trx
      .update(tripsTable)
      .set(
        decision === "keep"
          ? { fareConfirmStatus: "kept" }
          : {
              fareConfirmStatus: "declined",
              status: "cancelled",
              cancelledAt: sql`now()`,
              cancelReason: FARE_CANCEL_REASON,
              cancelReasonCode: FARE_CANCEL_REASON,
              cancelledBy: userId,
              cancelledByRole: "passenger",
              // The status before this update.
              cancelStage: sql`${tripsTable.status}`,
            },
      )
      .where(
        and(
          eq(tripsTable.id, tripId),
          eq(tripsTable.driverId, driverId),
          inArray(tripsTable.status, ["accepted", "arrived"]),
          fareQuestionOpenSql,
        ),
      )
      .returning();
    if (!updated) {
      const [latest] = await trx.select().from(tripsTable).where(eq(tripsTable.id, tripId));
      return latest ? closedAnswer(latest, decision) : TRIP_CHANGED;
    }
    if (decision === "keep") return { kind: "answered", trip: updated, result: "kept", replay: false };
    await restoreQueueEntry(trx, tripId, driverId);
    return {
      kind: "answered",
      trip: updated,
      result: "cancelled",
      replay: false,
      after: () => afterTripCancelled(updated, "passenger", null, null),
    };
  });
}
