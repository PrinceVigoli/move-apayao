import { Router, type IRouter } from "express";
import { and, asc, eq, gte, isNotNull, notExists, sql } from "drizzle-orm";
import {
  db,
  driverProfilesTable,
  fixedLoopReservationRatingsTable,
  fixedLoopReservationsTable,
  fixedLoopRunsTable,
  fleetVehiclesTable,
  tripRatingsTable,
  tripsTable,
  usersTable,
} from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { placeLabel } from "../lib/fixed-loop";
import {
  PENDING_RATING_WINDOW_DAYS,
  pickPendingRating,
  type PendingReservationCandidate,
  type PendingTripCandidate,
} from "../lib/pending-rating";

const router: IRouter = Router();

// Only the oldest item is ever returned, so a small page per kind is plenty.
const CANDIDATE_LIMIT = 20;

/**
 * GET /api/passenger/pending-rating
 *
 * The oldest completed trike trip or e-jeep reservation (last 7 days) that
 * the signed-in passenger has not rated yet, or `{ item: null }`.
 */
router.get("/passenger/pending-rating", requireAuth, requireRole("passenger"), async (req, res): Promise<void> => {
  const userId = (req as AuthenticatedRequest).user.id;
  const now = new Date();
  const cutoff = new Date(now.getTime() - PENDING_RATING_WINDOW_DAYS * 24 * 60 * 60 * 1000);

  const tripRows = await db
    .select({
      id: tripsTable.id,
      completedAt: tripsTable.completedAt,
      pickupAddress: tripsTable.pickupAddress,
      dropoffAddress: tripsTable.dropoffAddress,
      fareAmount: tripsTable.fareAmount,
      driverId: tripsTable.driverId,
      driverName: usersTable.fullName,
      fleetPlate: fleetVehiclesTable.plateNumber,
      profilePlate: driverProfilesTable.plateNumber,
    })
    .from(tripsTable)
    .leftJoin(usersTable, eq(usersTable.id, tripsTable.driverId))
    .leftJoin(fleetVehiclesTable, eq(fleetVehiclesTable.id, tripsTable.vehicleId))
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, tripsTable.driverId))
    .where(and(
      eq(tripsTable.passengerId, userId),
      eq(tripsTable.status, "completed"),
      isNotNull(tripsTable.driverId),
      gte(tripsTable.completedAt, cutoff),
      notExists(
        db.select({ one: sql`1` }).from(tripRatingsTable)
          .where(and(eq(tripRatingsTable.tripId, tripsTable.id), eq(tripRatingsTable.raterId, userId))),
      ),
    ))
    .orderBy(asc(tripsTable.completedAt), asc(tripsTable.id))
    .limit(CANDIDATE_LIMIT);

  // A reservation has no completion timestamp of its own; the run's end is
  // the best record, with the scheduled arrival as a fallback.
  const reservationCompletedAt = sql<Date>`coalesce(${fixedLoopRunsTable.endedAt}, ${fixedLoopRunsTable.arrivalAt})`;
  const reservationRows = await db
    .select({
      id: fixedLoopReservationsTable.id,
      completedAt: reservationCompletedAt,
      pickupIndex: fixedLoopReservationsTable.pickupIndex,
      dropoffIndex: fixedLoopReservationsTable.dropoffIndex,
      pickupKind: fixedLoopReservationsTable.pickupKind,
      dropoffKind: fixedLoopReservationsTable.dropoffKind,
      stops: fixedLoopRunsTable.stops,
      unitLabel: fixedLoopRunsTable.unitLabel,
      driverName: usersTable.fullName,
      profilePlate: driverProfilesTable.plateNumber,
    })
    .from(fixedLoopReservationsTable)
    .innerJoin(fixedLoopRunsTable, eq(fixedLoopRunsTable.id, fixedLoopReservationsTable.runId))
    .leftJoin(usersTable, eq(usersTable.id, fixedLoopRunsTable.driverId))
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, fixedLoopRunsTable.driverId))
    .where(and(
      eq(fixedLoopReservationsTable.passengerId, userId),
      eq(fixedLoopReservationsTable.status, "completed"),
      sql`${reservationCompletedAt} >= ${cutoff}`,
      notExists(
        db.select({ one: sql`1` }).from(fixedLoopReservationRatingsTable)
          .where(eq(fixedLoopReservationRatingsTable.reservationId, fixedLoopReservationsTable.id)),
      ),
    ))
    .orderBy(asc(reservationCompletedAt), asc(fixedLoopReservationsTable.id))
    .limit(CANDIDATE_LIMIT);

  const trips: PendingTripCandidate[] = tripRows.map((row) => ({
    id: row.id,
    completedAt: row.completedAt,
    title: row.pickupAddress && row.dropoffAddress ? `${row.pickupAddress} to ${row.dropoffAddress}` : "Trike ride",
    driverId: row.driverId,
    driverName: row.driverName,
    vehiclePlate: row.fleetPlate ?? row.profilePlate,
    fareAmount: row.fareAmount,
    rated: false,
  }));
  const reservations: PendingReservationCandidate[] = reservationRows.map((row) => ({
    id: row.id,
    // Raw SQL expressions skip drizzle's timestamp mapping.
    completedAt: row.completedAt ? new Date(row.completedAt) : null,
    title: row.dropoffIndex < row.stops.length
      ? `E-Jeep: ${placeLabel(row.stops, row, "pickup")} to ${placeLabel(row.stops, row, "dropoff")}`
      : "E-Jeep trip",
    driverName: row.driverName,
    vehiclePlate: row.profilePlate ?? row.unitLabel,
    rated: false,
  }));

  res.json({ item: pickPendingRating(trips, reservations, now) });
});

export default router;
