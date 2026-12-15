import { and, asc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import {
  db,
  driverLocationPointsTable as points,
  fixedLoopRunsTable as runs,
  loopVehiclesTable,
  tripsTable,
} from "@workspace/db";
import { computeTrailDistance, type DistanceSource, type TrailDistance, type TrailPoint } from "./trail-distance";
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
  options: { excludeTripPoints?: boolean } = {},
): Promise<TrailPoint[]> {
  const rows = await db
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
 * recorded one) can never be fully trusted, so a "gps" result is downgraded to
 * "gps_partial". "no_gps" stays "no_gps".
 */
export function fallbackSource(source: DistanceSource): DistanceSource {
  return source === "gps" ? "gps_partial" : source;
}

const NO_GPS: TrailDistance = { distanceKm: null, source: "no_gps", keptPoints: 0 };

/**
 * Stores GPS kilometres for a completed run. Never throws.
 * `useVehicleDriverFallback` is only for the backfill of old runs that have no
 * driver_id: the vehicle's current driver's trail is measured but no driver_id
 * is ever written.
 */
export async function recordRunDistance(
  runId: number,
  options: { useVehicleDriverFallback?: boolean } = {},
): Promise<void> {
  try {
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
      ? computeTrailDistance(
          await loadDriverTrail(driverId, run.startedAt, run.endedAt, undefined, {
            // A guessed driver may have driven a trike in this window; skip trip points.
            excludeTripPoints: guessedDriver,
          }),
          run.startedAt,
          run.endedAt,
        )
      : NO_GPS;
    const source = guessedDriver ? fallbackSource(result.source) : result.source;
    await db
      .update(runs)
      .set({ distanceKm: result.distanceKm, distanceSource: source })
      .where(eq(runs.id, runId));
  } catch (error) {
    logger.warn({ err: error, runId }, "Could not record run distance");
  }
}

/** Stores GPS kilometres for a completed trip. Never throws. */
export async function recordTripDistance(tripId: number): Promise<void> {
  try {
    const [trip] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId));
    if (!trip || trip.status !== "completed" || !trip.startedAt || !trip.completedAt) return;
    const result = trip.driverId
      ? computeTrailDistance(
          await loadDriverTrail(trip.driverId, trip.startedAt, trip.completedAt, tripId),
          trip.startedAt,
          trip.completedAt,
        )
      : NO_GPS;
    await db
      .update(tripsTable)
      .set({ travelledKm: result.distanceKm, travelledKmSource: result.source })
      .where(eq(tripsTable.id, tripId));
  } catch (error) {
    logger.warn({ err: error, tripId }, "Could not record trip distance");
  }
}
