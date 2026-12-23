import { eq, sql } from "drizzle-orm";
import { db, driverProfilesTable } from "@workspace/db";
import { updateDriverGeo, removeDriverGeo } from "./redis";
import { logger } from "./logger";
import { getEligibleDriverProfile } from "./driver-eligibility";
import { withDriverLock, type Transaction } from "./driver-lock";
import { clearQueueOutMarks, closeOpenQueueEntry } from "./terminal-queue-db";
import { MANILA_TODAY_SQL, manilaDaySql } from "./manila-time";
import { closeOpenDutySession, syncDutySession } from "./etrike-duty-db";
import { clearEtrikeLiveState } from "./etrike-live";

/**
 * Single place that keeps `driver_profiles.is_available` and the Redis geo
 * index (the thing trip-matching actually reads) in sync. Before this, the
 * trip lifecycle never touched `isAvailable` at all — a driver stayed fully
 * visible to the matcher for new trips while already driving someone else,
 * because their location pings (needed for the rider's live map) kept
 * re-adding them to the geo set regardless of their actual status.
 *
 * Call `markDriverUnavailable` the moment a driver is matched/assigned to a
 * trip, and `markDriverAvailable` the moment they're free again (trip
 * completed/cancelled/declined). Redis failures here are logged but never
 * thrown — matching degrades, it doesn't take down the request.
 *
 * The shift lifecycle (race review C3, rule 12) also lives here:
 * `startDriverShift` and `endDriverShift` are the only writers of
 * `is_on_shift`. `endDriverShift` also closes any open terminal queue entry.
 */

export async function markDriverUnavailable(driverId: string): Promise<void> {
  await db
    .update(driverProfilesTable)
    .set({ isAvailable: false, updatedAt: new Date() })
    .where(eq(driverProfilesTable.userId, driverId));

  try {
    await removeDriverGeo(driverId);
  } catch (err) {
    logger.warn({ err, driverId }, "Redis geo remove failed while marking driver unavailable (non-fatal)");
  }
}

export async function markDriverAvailable(driverId: string): Promise<void> {
  const eligible = await getEligibleDriverProfile(driverId);
  if (!eligible) {
    await db
      .update(driverProfilesTable)
      .set({ isAvailable: false, updatedAt: new Date() })
      .where(eq(driverProfilesTable.userId, driverId));
    try {
      await removeDriverGeo(driverId);
    } catch (err) {
      logger.warn({ err, driverId }, "Redis geo cleanup failed for ineligible driver");
    }
    return;
  }

  const [profile] = await db
    .update(driverProfilesTable)
    .set({ isAvailable: true, updatedAt: new Date() })
    .where(eq(driverProfilesTable.userId, driverId))
    .returning({ currentLat: driverProfilesTable.currentLat, currentLon: driverProfilesTable.currentLon });

  // Re-add them to the searchable geo set using their last known position,
  // so they're immediately matchable again instead of waiting for their
  // next GPS ping (which, for an idle driver, could be a while out).
  if (profile?.currentLat != null && profile?.currentLon != null) {
    try {
      await updateDriverGeo(driverId, profile.currentLat, profile.currentLon);
    } catch (err) {
      logger.warn({ err, driverId }, "Redis geo update failed while marking driver available (non-fatal)");
    }
  }
}

/* ------------------------------------------------------------------ */
/* Shift lifecycle (C3)                                                */
/* ------------------------------------------------------------------ */

export interface ShiftState {
  onShift: boolean;
  available: boolean;
  queued: boolean;
}

export type ShiftEvent = { type: "start"; eligible: boolean } | { type: "end" };

export interface ShiftOutcome {
  state: ShiftState;
  /** Close the open terminal queue entry (reason `offline`). */
  closeQueue: boolean;
  /** What to do with the dispatch geo index after commit. */
  geo: "add" | "remove";
}

/**
 * The shift state machine. Starting a shift never touches an existing queue
 * place (a restore or double tap must not lose it); ending one clears
 * everything, including the queue place.
 */
export function shiftTransition(state: ShiftState, event: ShiftEvent): ShiftOutcome {
  if (event.type === "start") {
    return {
      state: { onShift: true, available: event.eligible, queued: state.queued },
      closeQueue: false,
      geo: event.eligible ? "add" : "remove",
    };
  }
  return {
    state: { onShift: false, available: false, queued: false },
    closeQueue: state.queued,
    geo: "remove",
  };
}

/**
 * Puts the driver on shift inside `trx`. Dispatch availability needs the
 * committed row (eligibility is read outside the transaction), so the
 * caller runs `markDriverAvailable` after commit; `goOnline` does both.
 * `shift_started_at` (Part 13) is set once, `coalesce(shift_started_at,
 * now())`, so a restore or double tap keeps the original start.
 * `workday_started_at` (wellness statistics) is set to now() only when it is
 * null or falls on an earlier Manila date than today (DB clock), so a break
 * (offline, then online again the same day) keeps the working day's start.
 *
 * No pre-shift check is needed (owner decision 2026-12-23).
 * `shift_check_date` is no longer recorded and nothing reads it; it is
 * cleared here so a date stamped by an older server doesn't linger.
 */
export async function startDriverShift(trx: Transaction, driverId: string): Promise<void> {
  await withDriverLock(trx, driverId);
  await trx
    .update(driverProfilesTable)
    .set({
      isOnShift: true,
      isAvailable: false,
      shiftCheckDate: null,
      shiftStartedAt: sql`coalesce(${driverProfilesTable.shiftStartedAt}, now())`,
      workdayStartedAt: sql`case
        when ${driverProfilesTable.workdayStartedAt} is null
          or ${manilaDaySql(driverProfilesTable.workdayStartedAt)} <> ${MANILA_TODAY_SQL}
        then now()
        else ${driverProfilesTable.workdayStartedAt}
      end`,
      updatedAt: new Date(),
    })
    .where(eq(driverProfilesTable.userId, driverId));
  // An e-trike driver assigned to an active route is now on duty; a restore or double tap keeps the open session.
  await syncDutySession(trx, driverId);
}

export interface EndShiftResult {
  /** Set when this call closed the driver's queue entry, for post-commit cleanup. */
  closedQueueDriverId: string | null;
}

/**
 * Ends the driver's shift inside `trx`: closes and measures any open e-trike
 * duty session, closes any open terminal queue entry
 * (reason `offline`) and clears `is_on_shift`, `is_available` and
 * `shift_started_at` (`workday_started_at` is kept). The caller
 * runs `afterDriverShiftEnded` after commit (geo removal, Redis mark).
 * Never touches an active trip, run or walk-up (rule 13).
 */
export async function endDriverShift(trx: Transaction, driverId: string): Promise<EndShiftResult> {
  await withDriverLock(trx, driverId);
  await closeOpenDutySession(trx, driverId);
  const closed = await closeOpenQueueEntry(trx, driverId, "offline");
  const { state } = shiftTransition(
    { onShift: true, available: true, queued: closed !== null },
    { type: "end" },
  );
  await trx
    .update(driverProfilesTable)
    .set({ isOnShift: state.onShift, isAvailable: state.available, shiftStartedAt: null, updatedAt: new Date() })
    .where(eq(driverProfilesTable.userId, driverId));
  return { closedQueueDriverId: closed?.driverId ?? null };
}

/**
 * Post-commit side effects of `endDriverShift`: geo removal and, for an
 * e-trike, forgetting the last stop and Full flag so the next duty starts
 * "starting soon". Never throws.
 */
export async function afterDriverShiftEnded(driverId: string, result: EndShiftResult): Promise<void> {
  if (result.closedQueueDriverId) await clearQueueOutMarks([result.closedQueueDriverId]);
  try {
    await removeDriverGeo(driverId);
  } catch (err) {
    logger.warn({ err, driverId }, "Redis geo remove failed while ending driver shift");
  }
  await clearEtrikeLiveState(driverId);
}

/**
 * "Go online" from the driver app: start the shift, then join dispatch if
 * eligible. Never needs a pre-shift check, from any app or build (owner
 * decision 2026-12-23).
 */
export async function goOnline(driverId: string): Promise<void> {
  await db.transaction((trx) => startDriverShift(trx, driverId));
  await markDriverAvailable(driverId);
}

/** Ends the shift in its own transaction, then runs the post-commit cleanup. */
export async function goOffline(driverId: string): Promise<void> {
  const result = await db.transaction((trx) => endDriverShift(trx, driverId));
  await afterDriverShiftEnded(driverId, result);
}
