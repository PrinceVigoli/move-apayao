import { and, eq, inArray, sql } from "drizzle-orm";
import {
  auditLogsTable,
  db,
  driverProfilesTable,
  tripsTable,
  trikeTerminalsTable,
  walkUpTripsTable,
  type WalkUpTrip,
} from "@workspace/db";
import { logger } from "./logger";
import { withDriverLock, type Transaction } from "./driver-lock";
import { markDriverAvailable, markDriverUnavailable } from "./driver-availability";
import { shiftCheckStillValid } from "./driver-eligibility";
import { clearQueueOutMarks, closeOpenQueueEntry } from "./terminal-queue-db";
import { rematchTrip, type Rematch } from "./dispatch";
import { DRIVER_ACTIVE } from "./trip-status";
import { DISPATCH_LOCATION_FRESH_MS } from "./freshness";
import { computeTrailDistance } from "./trail-distance";
import { loadDriverTrail } from "./trail-distance-db";
import { isUniqueViolation, uniqueConstraint } from "./pg-errors";
import { WALK_UP_OPEN, walkUpReplayOutcome, walkUpStartDecision } from "./walk-up";

/**
 * Walk-up trips against the database (Part 11, race review A5). Start,
 * complete, cancel and force-close all run under the driver lock (rule 4);
 * every transition is a conditional `UPDATE … WHERE status = 'in_progress'
 * RETURNING` (rule 1); side effects run after commit (rule 22).
 */

export interface WalkUpView {
  id: number;
  driverId: string;
  terminalId: number | null;
  serviceClass: string;
  passengerCount: number;
  status: string;
  startedAt: string;
  endedAt: string | null;
  startLat: number | null;
  startLon: number | null;
  endLat: number | null;
  endLon: number | null;
  distanceM: number | null;
  distanceSource: string | null;
  fare: number | null;
}

/** PostGIS points come back as { x = longitude, y = latitude }. */
export function walkUpView(row: WalkUpTrip): WalkUpView {
  return {
    id: row.id,
    driverId: row.driverId,
    terminalId: row.terminalId,
    serviceClass: row.serviceClass,
    passengerCount: row.passengerCount,
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    startLat: row.startPosition?.y ?? null,
    startLon: row.startPosition?.x ?? null,
    endLat: row.endPosition?.y ?? null,
    endLon: row.endPosition?.x ?? null,
    distanceM: row.distanceM,
    distanceSource: row.distanceSource,
    fare: row.fare === null ? null : Number(row.fare),
  };
}

/** Stored with SRID 4326, like terminals and stations (review M1). */
function pointSql(position: { x: number; y: number } | null) {
  return position ? sql`ST_SetSRID(ST_MakePoint(${position.x}, ${position.y}), 4326)` : null;
}

/** The driver's stored position, if fresh enough to stamp a walk-up end. */
async function freshPosition(trx: Transaction, driverId: string): Promise<{ x: number; y: number } | null> {
  const [profile] = await trx
    .select({
      lat: driverProfilesTable.currentLat,
      lon: driverProfilesTable.currentLon,
      at: driverProfilesTable.lastLocationAt,
    })
    .from(driverProfilesTable)
    .where(eq(driverProfilesTable.userId, driverId));
  if (!profile || profile.lat === null || profile.lon === null || !profile.at) return null;
  if (Date.now() - profile.at.getTime() >= DISPATCH_LOCATION_FRESH_MS) return null;
  return { x: profile.lon, y: profile.lat };
}

async function findByClientRequest(driverId: string, clientRequestId: string): Promise<WalkUpTrip | null> {
  const [row] = await db
    .select()
    .from(walkUpTripsTable)
    .where(and(eq(walkUpTripsTable.driverId, driverId), eq(walkUpTripsTable.clientRequestId, clientRequestId)))
    .limit(1);
  return row ?? null;
}

/** The driver's open walk-up, or null. */
export async function loadOpenWalkUp(driverId: string): Promise<WalkUpTrip | null> {
  const [row] = await db
    .select()
    .from(walkUpTripsTable)
    .where(and(eq(walkUpTripsTable.driverId, driverId), inArray(walkUpTripsTable.status, [...WALK_UP_OPEN])))
    .limit(1);
  return row ?? null;
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

export type StartWalkUpResult =
  | { kind: "started"; walkUp: WalkUpTrip; after: () => Promise<void> }
  | { kind: "replay"; walkUp: WalkUpTrip }
  | { kind: "not_trike" }
  | { kind: "offline" }
  | { kind: "shift_check_required" }
  | { kind: "active_trip" }
  | { kind: "open_walk_up" };

type StartTx =
  | { kind: "started"; walkUp: WalkUpTrip; rematch: Rematch | null; leftQueue: boolean }
  | Exclude<StartWalkUpResult, { kind: "started" }>;

/**
 * Starts a walk-up under the driver lock (A5):
 * - a retried request (same clientRequestId) returns the stored walk-up;
 * - the driver must be a trike driver on shift;
 * - an open walk-up, or a ride the driver accepted, → refused;
 * - a ride offer still waiting (`matched`) is released to the next driver
 *   through `rematchTrip` (outcome `walk_up`) in the same transaction;
 * - an open queue entry closes with `walk_up`; the walk-up records its terminal.
 * The partial unique index on open walk-ups per driver backs all of this.
 */
export async function startWalkUp(
  driverId: string,
  input: { passengerCount: number; clientRequestId: string },
): Promise<StartWalkUpResult> {
  let outcome: StartTx;
  try {
    outcome = await db.transaction(async (trx): Promise<StartTx> => {
      await withDriverLock(trx, driverId);

      const [existing] = await trx
        .select()
        .from(walkUpTripsTable)
        .where(
          and(eq(walkUpTripsTable.driverId, driverId), eq(walkUpTripsTable.clientRequestId, input.clientRequestId)),
        )
        .limit(1);
      if (existing) return { kind: "replay", walkUp: existing };

      const [profile] = await trx
        .select({
          serviceClass: driverProfilesTable.serviceClass,
          isOnShift: driverProfilesTable.isOnShift,
          checkValid: shiftCheckStillValid,
        })
        .from(driverProfilesTable)
        .where(eq(driverProfilesTable.userId, driverId));
      if (!profile || (profile.serviceClass !== "ctrike" && profile.serviceClass !== "etrike")) {
        return { kind: "not_trike" };
      }
      if (!profile.isOnShift) return { kind: "offline" };
      // Part 15 (round 2, C): a shift held for the pre-shift check takes no new work.
      if (!profile.checkValid) return { kind: "shift_check_required" };

      const [open] = await trx
        .select({ id: walkUpTripsTable.id })
        .from(walkUpTripsTable)
        .where(and(eq(walkUpTripsTable.driverId, driverId), inArray(walkUpTripsTable.status, [...WALK_UP_OPEN])))
        .limit(1);
      const [trip] = await trx
        .select({ id: tripsTable.id, status: tripsTable.status })
        .from(tripsTable)
        .where(and(eq(tripsTable.driverId, driverId), inArray(tripsTable.status, [...DRIVER_ACTIVE])))
        .limit(1);

      const decision = walkUpStartDecision({ tripStatus: trip?.status ?? null, openWalkUp: Boolean(open) });
      if (decision === "reject") return open ? { kind: "open_walk_up" } : { kind: "active_trip" };

      let rematch: Rematch | null = null;
      if (decision === "release_offer_then_start") {
        rematch = await rematchTrip(trx, trip!.id, driverId, "walk_up");
        // Under the lock nothing else can move this driver's offer.
        if (!rematch) return { kind: "active_trip" };
      }

      const closed = await closeOpenQueueEntry(trx, driverId, "walk_up");
      const position = await freshPosition(trx, driverId);
      let terminalId = closed?.terminalId ?? null;
      if (terminalId === null && position) {
        const point = sql`ST_SetSRID(ST_MakePoint(${position.x}, ${position.y}), 4326)`;
        const distance = sql`ST_DistanceSphere(${trikeTerminalsTable.position}, ${point})`;
        const [inside] = await trx
          .select({ id: trikeTerminalsTable.id })
          .from(trikeTerminalsTable)
          .where(and(eq(trikeTerminalsTable.status, "open"), sql`${distance} <= ${trikeTerminalsTable.radiusM}`))
          .orderBy(distance)
          .limit(1);
        terminalId = inside?.id ?? null;
      }

      const [walkUp] = await trx
        .insert(walkUpTripsTable)
        .values({
          driverId,
          terminalId,
          serviceClass: profile.serviceClass,
          passengerCount: input.passengerCount,
          clientRequestId: input.clientRequestId,
          startPosition: pointSql(position),
        })
        .returning();
      return { kind: "started", walkUp: walkUp!, rematch, leftQueue: closed !== null };
    });
  } catch (err) {
    const constraint = uniqueConstraint(err);
    if (isUniqueViolation(err) && constraint === "walk_up_trips_driver_client_request_idx") {
      const stored = await findByClientRequest(driverId, input.clientRequestId);
      if (stored) return { kind: "replay", walkUp: stored };
    }
    if (isUniqueViolation(err) && constraint === "walk_up_trips_one_open_per_driver") {
      return { kind: "open_walk_up" };
    }
    throw err;
  }

  if (outcome.kind !== "started") return outcome;
  const { walkUp, rematch, leftQueue } = outcome;
  return {
    kind: "started",
    walkUp,
    after: async () => {
      // Out of dispatch for the duration, like an accepted trip.
      await markDriverUnavailable(driverId);
      if (leftQueue) await clearQueueOutMarks([driverId]);
      if (rematch) await rematch.after({ reason: "walk_up" });
    },
  };
}

/* ------------------------------------------------------------------ */
/* Complete, cancel, force-close                                       */
/* ------------------------------------------------------------------ */

export type FinishWalkUpResult =
  | { kind: "finished"; walkUp: WalkUpTrip }
  | { kind: "replay"; walkUp: WalkUpTrip }
  | { kind: "conflict"; walkUp: WalkUpTrip }
  | { kind: "not_found" };

/**
 * `in_progress → completed | cancelled` for the driver's own walk-up. A
 * replay of the same target returns the stored row (rule 1).
 */
export async function finishWalkUp(
  driverId: string,
  walkUpId: number,
  target: "completed" | "cancelled",
  fare: number | null,
): Promise<FinishWalkUpResult> {
  const finished = await db.transaction(async (trx) => {
    await withDriverLock(trx, driverId);
    const endPosition = await freshPosition(trx, driverId);
    const [row] = await trx
      .update(walkUpTripsTable)
      .set({
        status: target,
        endedAt: sql`now()`,
        endPosition: pointSql(endPosition),
        ...(target === "completed" ? { fare } : {}),
      })
      .where(
        and(
          eq(walkUpTripsTable.id, walkUpId),
          eq(walkUpTripsTable.driverId, driverId),
          inArray(walkUpTripsTable.status, [...WALK_UP_OPEN]),
        ),
      )
      .returning();
    return row ?? null;
  });

  if (!finished) {
    const [latest] = await db.select().from(walkUpTripsTable).where(eq(walkUpTripsTable.id, walkUpId)).limit(1);
    const decided = walkUpReplayOutcome(latest ?? null, driverId, target);
    if (decided.kind === "not_found") return decided;
    if (decided.kind === "replay") return { kind: "replay", walkUp: await withRecordedDistance(decided.row) };
    return { kind: decided.kind, walkUp: decided.row };
  }

  if (target === "completed") await recordWalkUpDistance(finished.id);
  await markDriverAvailable(driverId);
  const [stored] = await db.select().from(walkUpTripsTable).where(eq(walkUpTripsTable.id, finished.id)).limit(1);
  return { kind: "finished", walkUp: stored ?? finished };
}

export type ForceCloseWalkUpResult =
  | { kind: "closed"; walkUp: WalkUpTrip }
  | { kind: "replay"; walkUp: WalkUpTrip }
  | { kind: "conflict" }
  | { kind: "not_found" };

/** Admin force-close of a stuck walk-up (D3): conditional, locked, audited. */
export async function forceCloseWalkUp(
  adminId: string,
  walkUpId: number,
  input: { outcome: "completed" | "cancelled"; reason: string; fare: number | null },
): Promise<ForceCloseWalkUpResult> {
  const [current] = await db.select().from(walkUpTripsTable).where(eq(walkUpTripsTable.id, walkUpId)).limit(1);
  if (!current) return { kind: "not_found" };
  if (!(WALK_UP_OPEN as readonly string[]).includes(current.status)) {
    return current.status === input.outcome
      ? { kind: "replay", walkUp: await withRecordedDistance(current) }
      : { kind: "conflict" };
  }

  const closed = await db.transaction(async (trx) => {
    await withDriverLock(trx, current.driverId);
    const [row] = await trx
      .update(walkUpTripsTable)
      .set({
        status: input.outcome,
        endedAt: sql`now()`,
        closedBy: adminId,
        closeReason: input.reason,
        ...(input.outcome === "completed" ? { fare: input.fare } : {}),
      })
      .where(and(eq(walkUpTripsTable.id, walkUpId), inArray(walkUpTripsTable.status, [...WALK_UP_OPEN])))
      .returning();
    if (!row) return null;
    await trx.insert(auditLogsTable).values({
      actorUserId: adminId,
      action: "walk_up.force_closed",
      targetUserId: row.driverId,
      metadata: { walkUpId, outcome: input.outcome, reason: input.reason, fare: input.fare },
    });
    return row;
  });

  if (!closed) {
    const [latest] = await db.select().from(walkUpTripsTable).where(eq(walkUpTripsTable.id, walkUpId)).limit(1);
    return latest?.status === input.outcome
      ? { kind: "replay", walkUp: await withRecordedDistance(latest) }
      : { kind: "conflict" };
  }
  if (input.outcome === "completed") await recordWalkUpDistance(closed.id);
  await markDriverAvailable(closed.driverId);
  return { kind: "closed", walkUp: closed };
}

/**
 * A replay of a completed walk-up returns the row with its GPS distance. The
 * request that closed it records the distance after its commit, so a
 * concurrent retry can read the row in between (distance_source still null).
 * Recording is idempotent (same trail, same window), so the replay records it
 * too and re-reads; this also fills a distance the closer never wrote.
 */
async function withRecordedDistance(row: WalkUpTrip): Promise<WalkUpTrip> {
  if (row.status !== "completed" || row.distanceSource !== null) return row;
  await recordWalkUpDistance(row.id);
  const [stored] = await db.select().from(walkUpTripsTable).where(eq(walkUpTripsTable.id, row.id)).limit(1);
  return stored ?? row;
}

/**
 * Stores the GPS distance of a completed walk-up, measured from the driver's
 * location points in [started_at, ended_at] with the same trail rules as
 * trips (lib/trail-distance). Never throws.
 */
export async function recordWalkUpDistance(walkUpId: number): Promise<void> {
  try {
    const [row] = await db.select().from(walkUpTripsTable).where(eq(walkUpTripsTable.id, walkUpId)).limit(1);
    if (!row || row.status !== "completed" || !row.endedAt) return;
    const result = computeTrailDistance(
      await loadDriverTrail(row.driverId, row.startedAt, row.endedAt),
      row.startedAt,
      row.endedAt,
    );
    await db
      .update(walkUpTripsTable)
      .set({
        distanceM: result.distanceKm === null ? null : Math.round(result.distanceKm * 1000),
        distanceSource: result.source,
      })
      .where(eq(walkUpTripsTable.id, walkUpId));
  } catch (err) {
    logger.warn({ err, walkUpId }, "Could not record walk-up distance");
  }
}
