import { and, eq, inArray, sql } from "drizzle-orm";
import type { Rematch } from "./dispatch";
import {
  db,
  driverProfilesTable,
  fixedLoopRunsTable,
  loopVehiclesTable,
  tripsTable,
  walkUpTripsTable,
} from "@workspace/db";
import { updateDriverGeo, removeDriverGeo } from "./redis";
import { logger } from "./logger";
import { DRIVER_BUSY_TRIP_STATUSES, getEligibleDriverProfile } from "./driver-eligibility";
import { withDriverLock, type Transaction } from "./driver-lock";
import { clearQueueOutMarks, closeOpenQueueEntry } from "./terminal-queue-db";
import type { DriverApp } from "./app-variant";
import { MANILA_TODAY_SQL, manilaDaySql } from "./manila-time";
import { RUN_ACTIVE } from "./run-status";
import { WALK_UP_OPEN } from "./walk-up";
import { SHIFT_CHECK_REQUIRED_CODE, checkStopAction, goOnlineDecision } from "./shift-check";
import { passedCheckToday } from "./shift-check-db";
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
 * `checkDate` (C2) is the Manila date of the pre-shift check a new app went
 * online with, or null for an old build; dispatch stops offering work once
 * it is no longer today.
 */
export async function startDriverShift(
  trx: Transaction,
  driverId: string,
  { checkDate }: { checkDate: string | null },
): Promise<void> {
  await withDriverLock(trx, driverId);
  await trx
    .update(driverProfilesTable)
    .set({
      isOnShift: true,
      isAvailable: false,
      shiftCheckDate: checkDate,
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

/** Trip statuses that are work in hand: a pending offer (`matched`) is not. */
const WORK_IN_HAND = DRIVER_BUSY_TRIP_STATUSES.filter((s) => s !== "matched");

/**
 * An accepted / arrived / in-progress trip, an open walk-up, or an e-jeep
 * run in progress. A pending offer doesn't count: `stopNewWorkForCheck`
 * releases it first.
 */
export async function hasActiveWork(trx: Transaction, driverId: string): Promise<boolean> {
  const { rows } = await trx.execute<{ busy: boolean }>(sql`select (
    exists (select 1 from ${tripsTable} where ${tripsTable.driverId} = ${driverId}
      and ${inArray(tripsTable.status, [...WORK_IN_HAND])})
    or exists (select 1 from ${walkUpTripsTable} where ${walkUpTripsTable.driverId} = ${driverId}
      and ${inArray(walkUpTripsTable.status, [...WALK_UP_OPEN])})
    or exists (select 1 from ${fixedLoopRunsTable}
      inner join ${loopVehiclesTable} on ${loopVehiclesTable.id} = ${fixedLoopRunsTable.vehicleId}
      where ${loopVehiclesTable.driverId} = ${driverId}
        and ${inArray(fixedLoopRunsTable.status, [...RUN_ACTIVE])})
  ) as busy`);
  return rows[0]?.busy === true;
}

export type CheckStop = (
  | { kind: "none" }
  | { kind: "ended"; result: EndShiftResult }
  | { kind: "held" }
) & {
  /** A pending offer released to the next driver (round 2 A); `after()` re-dispatches it. */
  released?: Rematch;
};

/**
 * Takes a driver off new dispatch because they have no passing pre-shift
 * check for today: after a failed attempt (M3 ruling) or a refused
 * new-app go-online (I1). Runs inside `trx` under the driver lock.
 * - First, a pending offer (`matched`) is released through `rematchTrip`
 *   (outcome `shift_check`), so the driver can't accept it; it never
 *   counts as work in hand.
 * - Off shift: nothing more.
 * - On shift and idle: the shift ends through `endDriverShift`, as if the
 *   driver went offline (which the server never blocks).
 * - On shift with active work: the work is untouched and finishes (rule 13).
 *   The driver is marked unavailable, and the shift is put under today's
 *   check rule (`shift_check_date` = today), so dispatch and the queue skip
 *   them, even after the work ends, until today's latest attempt passes.
 * The caller runs `afterCheckStop` after commit.
 */
export async function stopNewWorkForCheck(trx: Transaction, driverId: string): Promise<CheckStop> {
  await withDriverLock(trx, driverId);
  const released = await releasePendingOffer(trx, driverId);
  const extra = released ? { released } : {};
  const [profile] = await trx
    .select({ isOnShift: driverProfilesTable.isOnShift })
    .from(driverProfilesTable)
    .where(eq(driverProfilesTable.userId, driverId));
  const action = checkStopAction({
    onShift: profile?.isOnShift === true,
    activeWork: profile?.isOnShift === true && (await hasActiveWork(trx, driverId)),
  });
  if (action === "none") return { kind: "none", ...extra };
  if (action === "end_shift") return { kind: "ended", result: await endDriverShift(trx, driverId), ...extra };
  await trx
    .update(driverProfilesTable)
    .set({ isAvailable: false, shiftCheckDate: sql`${MANILA_TODAY_SQL}`, updatedAt: new Date() })
    .where(eq(driverProfilesTable.userId, driverId));
  return { kind: "held", ...extra };
}

/** Releases this driver's pending offer, if any (one at most: trips_active_driver_unique_idx). */
async function releasePendingOffer(trx: Transaction, driverId: string): Promise<Rematch | undefined> {
  const [offer] = await trx
    .select({ id: tripsTable.id })
    .from(tripsTable)
    .where(and(eq(tripsTable.driverId, driverId), eq(tripsTable.status, "matched")))
    .limit(1);
  if (!offer) return undefined;
  // Loaded lazily: dispatch imports this module.
  const { rematchTrip } = await import("./dispatch");
  return (await rematchTrip(trx, offer.id, driverId, "shift_check")) ?? undefined;
}

/** Post-commit side effects of `stopNewWorkForCheck`. Never throws. */
export async function afterCheckStop(driverId: string, stop: CheckStop): Promise<void> {
  if (stop.kind === "ended") {
    await afterDriverShiftEnded(driverId, stop.result);
  } else if (stop.kind === "held") {
    try {
      await removeDriverGeo(driverId);
    } catch (err) {
      logger.warn({ err, driverId }, "Redis geo remove failed while holding a driver for the pre-shift check");
    }
  }
  if (stop.released) {
    try {
      await stop.released.after({ reason: "shift_check" });
    } catch (err) {
      logger.error({ err, driverId, tripId: stop.released.released.id }, "Re-dispatch after a shift-check release failed");
    }
  }
}

export type GoOnlineResult =
  | { ok: true }
  | { ok: false; code: typeof SHIFT_CHECK_REQUIRED_CODE; stopped: CheckStop["kind"] };

/**
 * "Go online" from the driver app: start the shift, then join dispatch if
 * eligible. A new app (`app` set from X-Move-App) needs today's latest
 * pre-shift check to have passed (Part 15, M3), read under the driver lock
 * in the same transaction that starts the shift (A11). Without it the shift
 * doesn't start, and a shift already running is taken off new dispatch in
 * the same transaction (I1, `stopNewWorkForCheck`), so a refused new app
 * never leaves an old, unchecked shift dispatchable. An old build (`app`
 * null) behaves as before.
 */
export async function goOnline(driverId: string, { app }: { app: DriverApp | null }): Promise<GoOnlineResult> {
  let stop: CheckStop = { kind: "none" };
  const result = await db.transaction(async (trx): Promise<GoOnlineResult> => {
    await withDriverLock(trx, driverId);
    let checkDate: string | null = null;
    if (app !== null) {
      const { today, passed } = await passedCheckToday(trx, driverId);
      if (goOnlineDecision({ app, goingOnline: true, passedToday: passed }) === "shift_check_required") {
        stop = await stopNewWorkForCheck(trx, driverId);
        return { ok: false, code: SHIFT_CHECK_REQUIRED_CODE, stopped: stop.kind };
      }
      checkDate = today;
    }
    await startDriverShift(trx, driverId, { checkDate });
    return { ok: true };
  });
  if (result.ok) await markDriverAvailable(driverId);
  else await afterCheckStop(driverId, stop);
  return result;
}

/** Ends the shift in its own transaction, then runs the post-commit cleanup. */
export async function goOffline(driverId: string): Promise<void> {
  const result = await db.transaction((trx) => endDriverShift(trx, driverId));
  await afterDriverShiftEnded(driverId, result);
}
