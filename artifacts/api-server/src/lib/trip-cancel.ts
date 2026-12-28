import { and, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import {
  auditLogsTable,
  db,
  driverLocationPointsTable,
  tripsTable,
  type IncidentReport,
  type Trip,
} from "@workspace/db";
import { hasProvincialAdminAccess } from "../middlewares/auth";
import {
  NO_SHOW_WAIT_MS,
  SAFETY_REPORT_INCIDENT_TYPE,
  SAFETY_REPORT_SEVERITY,
  canCancelAsNoShow,
  cancelFieldsForViewer,
  cancelNotice,
  cancelSideEffects,
  validateCancel,
  type CancelActor,
} from "./cancel-reasons";
import { afterDriverShiftEnded, endDriverShift, markDriverAvailable, type EndShiftResult } from "./driver-availability";
import { withDriverLock, type Transaction } from "./driver-lock";
import { insertIncidentReport, notifyStaffOfIncident } from "./incidents";
import { logger } from "./logger";
import { sendPushToUser } from "./push";
import { publishTripUpdate } from "./redis";
import { NO_SHOW_LOCATION_FRESH_MS } from "./freshness";
import { restoreQueueEntry } from "./terminal-queue-db";
import { PRE_ACCEPT } from "./trip-status";
import { getBestDriverLocations } from "./vehicles";

export type CancelViewer = "passenger" | "driver" | "admin";

export type CancelTripResult =
  | {
      kind: "cancelled";
      actor: Exclude<CancelActor, "system">;
      trip: Trip;
      driverOffline: boolean;
      /** Post-commit side effects (rule 22): availability, publish, pushes. Never throws. */
      after: () => Promise<void>;
    }
  | { kind: "replay"; actor: CancelViewer; trip: Trip }
  | { kind: "error"; status: number; body: { error: string; code?: string; remainingSeconds?: number } };

const TRIP_CHANGED = {
  status: 409,
  body: { error: "This trip already changed. Refresh and try again.", code: "TRIP_CHANGED" },
} as const;

/** The passenger can still answer the fare question, by database time. */
export const fareQuestionOpenSql = sql<boolean>`coalesce(${tripsTable.fareConfirmStatus} = 'pending' and ${tripsTable.fareConfirmExpiresAt} > now(), false)`;

/** Who the caller is for this trip, or null when they may not cancel it. */
function actorFor(trip: Trip, user: { id: string; role: string }): Exclude<CancelActor, "system"> | null {
  if (trip.passengerId === user.id) return "passenger";
  if (trip.driverId != null && trip.driverId === user.id) return "driver";
  if (hasProvincialAdminAccess(user.role)) return "admin";
  return null;
}

/**
 * True when the driver's phone sent any fix flagged as mocked (a fake-GPS
 * app) in the no-show freshness window before `now`. The live position
 * carries no flag, so this reads the location history, which keeps the
 * phone's `isMocked` on every point (the live route stores every mocked
 * point, unthrottled). A point counts when either its phone time or its
 * server arrival time is in the window, so a phone clock set back cannot
 * hide it. A step of its own inside the cancel transaction (a savepoint), so
 * that a failure cannot abort it; if the history can't be read, the check stays
 * open and logs a warning.
 */
async function hasRecentMockedFix(trx: Transaction, driverId: string, now: Date): Promise<boolean> {
  try {
    const since = new Date(now.getTime() - NO_SHOW_LOCATION_FRESH_MS);
    // History is kept for points under 24 h old; the bound keeps the index scan short.
    const oldest = new Date(now.getTime() - 24 * 60 * 60_000);
    const [row] = await trx.transaction((step) =>
      step
        .select({ id: driverLocationPointsTable.id })
        .from(driverLocationPointsTable)
        .where(
          and(
            eq(driverLocationPointsTable.driverId, driverId),
            gte(driverLocationPointsTable.capturedAt, oldest),
            eq(driverLocationPointsTable.isMocked, true),
            or(
              gte(driverLocationPointsTable.capturedAt, since),
              gte(driverLocationPointsTable.receivedAt, since),
            ),
          ),
        )
        .limit(1),
    );
    return row !== undefined;
  } catch (err) {
    logger.warn({ err, driverId }, "No-show mock-location check unavailable; allowing");
    return false;
  }
}

/** How often a passenger's cancel is tried again when only the offer changed. */
const CANCEL_RETRIES = 2;

const isPreAccept = (status: string): boolean => (PRE_ACCEPT as readonly string[]).includes(status);

/** The same actor cancelled it already (rule 1 / C18): a replay, 200. */
function isReplay(trip: Trip, userId: string): boolean {
  return trip.status === "cancelled" && trip.cancelledBy === userId;
}

interface CancelTripInput {
  tripId: number;
  user: { id: string; role: string };
  reason: string;
  details?: string | null;
  /** No clientRequestId: a build from before Part 23 (legacy reason codes accepted). */
  legacy: boolean;
}

/**
 * Cancels `tripId` as the calling user (Part 23). Actor-aware: the reason
 * must belong to the caller's set for the trip's current status. One
 * conditional `UPDATE … WHERE status = <stage> AND driver_id = <locked
 * driver>` settles races with accept, arrive, start and dispatch; the loser
 * gets 409, a same-actor replay 200. While no driver has accepted, an offer
 * that goes out or ends in between is nothing the passenger did or sees: their
 * cancel is tried again with the trip as it is then, never after an accept.
 *
 * Inside the transaction, after the driver lock: the update, the shift end
 * for `vehicle_problem` / `driver_emergency` (so the driver can't be
 * dispatched between the cancel and going offline), and the `safety_report`
 * incident (so a cancel never commits without its report). After commit:
 * availability, the trip publish, the pushes.
 *
 * A passenger's cancel while the fare question is open also declines the new
 * fare (release 2), so it is as free as answering "cancel": it keeps its own
 * reason, counts against nobody, and gives the driver their queue place back.
 */
export async function cancelTripAs(input: CancelTripInput): Promise<CancelTripResult> {
  const [trip] = await db.select().from(tripsTable).where(eq(tripsTable.id, input.tripId));
  if (!trip) return { kind: "error", status: 404, body: { error: "Trip not found" } };
  return cancelReadTrip(input, trip, CANCEL_RETRIES);
}

/** Cancels `trip` as it was read; it must still have that status and driver. */
async function cancelReadTrip(input: CancelTripInput, trip: Trip, retries: number): Promise<CancelTripResult> {
  const { tripId, user } = input;
  const actor = actorFor(trip, user);
  if (!actor) {
    // A driver released from this trip, or a stranger.
    return { kind: "error", status: 403, body: { error: "Forbidden" } };
  }
  if (trip.status === "cancelled") {
    return isReplay(trip, user.id) ? { kind: "replay", actor, trip } : { kind: "error", ...TRIP_CHANGED };
  }

  const validation = validateCancel({
    actor,
    stage: trip.status,
    reason: input.reason,
    details: input.details,
    legacy: input.legacy,
  });
  if (!validation.ok) {
    return { kind: "error", status: validation.status, body: { error: validation.error, code: validation.code } };
  }
  const { reasonCode, details } = validation;
  const noShow = actor === "driver" && reasonCode === "passenger_no_show";
  const stage = trip.status;
  // The update pins the status to `stage`, so the effects match what commits.
  const effects = cancelSideEffects(actor, reasonCode, stage);

  const outcome = await db.transaction(async (trx) => {
    // Driver lock first (rule 4); the update re-checks the driver it locked.
    if (trip.driverId) await withDriverLock(trx, trip.driverId);

    if (noShow) {
      const { rows } = await trx.execute<{ now: Date | string }>(sql`select now() as now`);
      const now = new Date(rows[0]!.now);
      const best = (await getBestDriverLocations([user.id], trx)).get(user.id) ?? null;
      // Only the phone can fake its GPS; a vehicle tracker's fix is trusted.
      const mocked = best?.source === "smartphone_gps" ? await hasRecentMockedFix(trx, user.id, now) : false;
      const position = best ? { ...best, mocked } : null;
      const check = canCancelAsNoShow(trip, position, now);
      if (!check.ok && check.code === "NO_SHOW_LOCATION_MOCKED") {
        // Kept for the MOVE office: the audit log shows who tried it, on which trip.
        await trx.insert(auditLogsTable).values({
          actorUserId: user.id,
          action: "trip.no_show_refused_mock_location",
          targetUserId: trip.passengerId,
          metadata: { tripId },
        });
      }
      if (!check.ok) {
        return {
          kind: "refused" as const,
          body: { error: check.error, code: check.code, remainingSeconds: check.remainingSeconds },
        };
      }
    }

    const [updated] = await trx
      .update(tripsTable)
      .set({
        status: "cancelled",
        // DB time, like the sweeper (rule 9, review m6).
        cancelledAt: sql`now()`,
        cancelReason: details ? `${reasonCode}: ${details}` : reasonCode,
        cancelReasonCode: reasonCode,
        cancelDetails: details,
        cancelledBy: user.id,
        cancelledByRole: actor,
        cancelStage: stage,
        offerExpiresAt: null,
        fareConfirmStatus:
          actor === "passenger"
            ? sql`case when ${fareQuestionOpenSql} then 'declined' else ${tripsTable.fareConfirmStatus} end`
            : undefined,
      })
      .where(
        and(
          eq(tripsTable.id, tripId),
          eq(tripsTable.status, stage),
          trip.driverId ? eq(tripsTable.driverId, trip.driverId) : isNull(tripsTable.driverId),
          // Server time decides the 5-minute wait (rule 9), re-checked in the update.
          noShow ? lte(tripsTable.arrivedAt, sql`now() - make_interval(secs => ${NO_SHOW_WAIT_MS / 1000})`) : undefined,
        ),
      )
      .returning();
    if (!updated) return { kind: "lost" as const };
    if (updated.fareConfirmStatus === "declined" && updated.driverId) {
      await restoreQueueEntry(trx, tripId, updated.driverId);
    }

    let shiftEnded: EndShiftResult | null = null;
    if (effects.goOffline && updated.driverId) shiftEnded = await endDriverShift(trx, updated.driverId);

    let report: IncidentReport | null = null;
    if (effects.safetyReport) {
      report = await insertIncidentReport(trx, {
        reporterId: user.id,
        tripId,
        type: SAFETY_REPORT_INCIDENT_TYPE,
        severity: SAFETY_REPORT_SEVERITY,
        lat: trip.pickupLat,
        lon: trip.pickupLon,
        // No copy of the free-text details: they stay on the linked trip, where
        // account deletion clears them (review m9).
        description: `Trip cancelled by the ${actor} (${reasonCode}) at ${stage}. See the trip for details.`,
      });
    }

    if (actor === "admin") {
      await trx.insert(auditLogsTable).values({
        actorUserId: user.id,
        action: "trip.cancelled",
        targetUserId: updated.driverId ?? updated.passengerId,
        metadata: { tripId, from: stage, reason: reasonCode, details },
      });
    }
    return { kind: "cancelled" as const, trip: updated, shiftEnded, report };
  });

  if (outcome.kind === "refused") return { kind: "error", status: 409, body: outcome.body };
  if (outcome.kind === "lost") {
    const [latest] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId));
    if (latest && isReplay(latest, user.id)) return { kind: "replay", actor, trip: latest };
    // With `latest`, not a new read: an accept right after it is a 409 again.
    if (retries > 0 && actor === "passenger" && latest && isPreAccept(stage) && isPreAccept(latest.status)) {
      return cancelReadTrip(input, latest, retries - 1);
    }
    return { kind: "error", ...TRIP_CHANGED };
  }

  const cancelled = outcome.trip;
  return {
    kind: "cancelled",
    actor,
    trip: cancelled,
    driverOffline: outcome.shiftEnded !== null,
    after: () => afterTripCancelled(cancelled, actor, outcome.shiftEnded, outcome.report),
  };
}

export async function afterTripCancelled(
  trip: Trip,
  actor: Exclude<CancelActor, "system">,
  shiftEnded: EndShiftResult | null,
  report: IncidentReport | null,
): Promise<void> {
  try {
    if (trip.driverId) {
      // After commit: eligibility reads the committed trip, which no longer
      // holds the driver (inside the transaction it still would).
      if (shiftEnded) await afterDriverShiftEnded(trip.driverId, shiftEnded);
      else await markDriverAvailable(trip.driverId);
    }
  } catch (err) {
    logger.warn({ err, tripId: trip.id }, "Driver availability after cancel failed (non-fatal)");
  }

  // Both parties may be on the trip channel: publish what the other party may see.
  const counterpart: CancelViewer = actor === "passenger" ? "driver" : "passenger";
  await publishTripUpdate(trip.id, { event: "cancelled", trip: cancelFieldsForViewer(trip, counterpart) }).catch((err) =>
    logger.warn({ err, tripId: trip.id }, "Redis publish failed (non-fatal)"),
  );

  const notify = (userId: string, audience: "passenger" | "driver") => {
    const { title, body } = cancelNotice({ actor, reasonCode: trip.cancelReasonCode, fareConfirmStatus: trip.fareConfirmStatus }, audience);
    void sendPushToUser(userId, {
      title,
      body,
      data: { type: "trip_status", tripId: trip.id, status: "cancelled" },
    });
  };
  if (actor !== "passenger") notify(trip.passengerId, "passenger");
  if (actor !== "driver" && trip.driverId) notify(trip.driverId, "driver");

  if (report) await notifyStaffOfIncident(report);
}
