import { and, asc, eq, gte, isNull, lt, lte, or, sql } from "drizzle-orm";
import {
  db,
  driverLocationPointsTable as points,
  fixedLoopRunsTable as runs,
  loopVehiclesTable,
  tripsTable,
} from "@workspace/db";
import type { TrailPoint } from "./trail-distance";
import type { Transaction } from "./driver-lock";
import { matchTrail, type MatchOptions, type RoadMatch, type TravelledSource } from "./road-match";
import { logger } from "./logger";

/**
 * The driver credited with a run: the driver who pressed Start, otherwise the
 * loop vehicle's current driver (an admin or dispatcher started it). Never
 * guesses beyond those two.
 */
export function runDriverForStart(
  actor: { id: string; role: string },
  vehicleDriverId: string | null,
): string | null {
  return actor.role === "driver" ? actor.id : vehicleDriverId;
}

export async function loadDriverTrail(
  driverId: string,
  from: Date,
  to: Date,
  tripId?: number,
  options: { excludeTripPoints?: boolean; reader?: typeof db | Transaction } = {},
): Promise<TrailPoint[]> {
  // A transaction passed as `reader` reads the trail inside it (an e-trike duty session closes and measures in one).
  const reader = options.reader ?? db;
  const rows = await reader
    .select({
      lat: sql<number>`ST_Y(${points.position})`,
      lon: sql<number>`ST_X(${points.position})`,
      capturedAt: points.capturedAt,
      accuracyM: points.accuracyM,
      isMocked: points.isMocked,
    })
    .from(points)
    .where(
      and(
        eq(points.driverId, driverId),
        gte(points.capturedAt, from),
        lte(points.capturedAt, to),
        ...(tripId === undefined ? [] : [eq(points.tripId, tripId)]),
        ...(options.excludeTripPoints ? [isNull(points.tripId)] : []),
      ),
    )
    .orderBy(asc(points.capturedAt));
  return rows.map((r) => ({
    lat: Number(r.lat),
    lon: Number(r.lon),
    capturedAt: r.capturedAt,
    accuracyM: r.accuracyM,
    isMocked: r.isMocked,
  }));
}

/**
 * A trail measured from a guessed driver (the vehicle's current driver, not a
 * recorded one) can never be fully trusted, so a full result is downgraded to
 * its partial form. "no_gps" stays "no_gps".
 */
export function fallbackSource(source: TravelledSource): TravelledSource {
  if (source === "gps") return "gps_partial";
  if (source === "osrm_match") return "osrm_partial";
  return source;
}

const NO_GPS: RoadMatch = { distanceKm: null, source: "no_gps", keptPoints: 0, confidence: null, matchedPolyline: null };

/**
 * DB time at the start of a computation. It is the computation's version: the
 * write below only lands when no computation that started later has written.
 */
async function computationStartedAt(): Promise<Date> {
  const { rows } = await db.execute<{ now: Date | string }>(sql`select clock_timestamp() as now`);
  return new Date(rows[0]!.now);
}

/**
 * Stores a run's measured distance unless a newer computation already did.
 * Returns whether this one was written.
 */
export async function writeRunDistance(
  runId: number,
  result: Pick<RoadMatch, "distanceKm" | "source">,
  computedAt: Date,
): Promise<boolean> {
  const written = await db
    .update(runs)
    .set({ distanceKm: result.distanceKm, distanceSource: result.source, distanceComputedAt: computedAt })
    .where(and(eq(runs.id, runId), or(isNull(runs.distanceComputedAt), lt(runs.distanceComputedAt, computedAt))))
    .returning({ id: runs.id });
  return written.length > 0;
}

/**
 * Stores a trip's measured distance and matched route unless a newer
 * computation already did. The route is location data: it is never written
 * for a trip whose passenger or driver account has been deleted, even by a
 * computation that started before the deletion. Returns whether it was written.
 */
export async function writeTripDistance(
  tripId: number,
  result: Pick<RoadMatch, "distanceKm" | "source" | "matchedPolyline">,
  computedAt: Date,
): Promise<boolean> {
  const polyline = result.matchedPolyline
    ? sql`case when exists (
        select 1 from users u
        where u.id in (${tripsTable.passengerId}, ${tripsTable.driverId}) and u.deleted_at is not null
      ) then null else ${result.matchedPolyline} end`
    : null;
  const written = await db
    .update(tripsTable)
    .set({
      travelledKm: result.distanceKm,
      travelledKmSource: result.source,
      travelledPolyline: polyline,
      travelledKmComputedAt: computedAt,
    })
    .where(
      and(
        eq(tripsTable.id, tripId),
        or(isNull(tripsTable.travelledKmComputedAt), lt(tripsTable.travelledKmComputedAt, computedAt)),
      ),
    )
    .returning({ id: tripsTable.id });
  return written.length > 0;
}

/**
 * Stores measured kilometres for a completed run: road-matched by OSRM when
 * available, otherwise from the GPS points. Never throws; callers run it after
 * their transaction commits and never wait on it.
 * `useVehicleDriverFallback` is only for the backfill of old runs that have no
 * driver_id: the vehicle's current driver's trail is measured but no driver_id
 * is ever written.
 */
export async function recordRunDistance(
  runId: number,
  options: { useVehicleDriverFallback?: boolean; match?: MatchOptions } = {},
): Promise<void> {
  try {
    const computedAt = await computationStartedAt();
    const [run] = await db.select().from(runs).where(eq(runs.id, runId));
    if (!run || run.status !== "completed" || !run.startedAt || !run.endedAt) return;
    let driverId = run.driverId;
    let guessedDriver = false;
    if (!driverId && options.useVehicleDriverFallback) {
      const [vehicle] = await db
        .select({ driverId: loopVehiclesTable.driverId })
        .from(loopVehiclesTable)
        .where(eq(loopVehiclesTable.id, run.vehicleId));
      driverId = vehicle?.driverId ?? null;
      guessedDriver = driverId !== null;
    }
    const result = driverId
      ? await matchTrail(
          await loadDriverTrail(driverId, run.startedAt, run.endedAt, undefined, {
            // A guessed driver may have driven a trike in this window; skip trip points.
            excludeTripPoints: guessedDriver,
          }),
          run.startedAt,
          run.endedAt,
          options.match,
        )
      : NO_GPS;
    const source = guessedDriver ? fallbackSource(result.source) : result.source;
    const written = await writeRunDistance(runId, { distanceKm: result.distanceKm, source }, computedAt);
    if (!written) logger.debug({ runId }, "Run distance superseded by a newer computation");
  } catch (error) {
    logger.warn({ err: error, runId }, "Could not record run distance");
  }
}

/**
 * Stores measured kilometres for a completed trip: road-matched by OSRM when
 * available, otherwise from the GPS points. Never throws; callers run it after
 * their transaction commits and never wait on it.
 */
export async function recordTripDistance(tripId: number, options: { match?: MatchOptions } = {}): Promise<void> {
  try {
    const computedAt = await computationStartedAt();
    const [trip] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId));
    if (!trip || trip.status !== "completed" || !trip.startedAt || !trip.completedAt) return;
    const result = trip.driverId
      ? await matchTrail(
          await loadDriverTrail(trip.driverId, trip.startedAt, trip.completedAt, tripId),
          trip.startedAt,
          trip.completedAt,
          options.match,
        )
      : NO_GPS;
    const written = await writeTripDistance(tripId, result, computedAt);
    if (!written) logger.debug({ tripId }, "Trip distance superseded by a newer computation");
  } catch (error) {
    logger.warn({ err: error, tripId }, "Could not record trip distance");
  }
}
