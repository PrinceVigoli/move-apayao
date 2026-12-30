import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { db, fixedLoopRunsTable, loopVehiclesTable, tripsTable, usersTable, walkUpTripsTable } from "@workspace/db";
import type { Transaction } from "./driver-lock";
import { RUN_ACTIVE } from "./run-status";
import { FORCE_CLOSABLE } from "./trip-status";
import { WALK_UP_OPEN } from "./walk-up";

/**
 * Rides that began before `cutoff` and that nobody has ended. The list for the
 * office and the number on its first page read the same conditions, so what
 * the button opens is exactly what was counted.
 */
type Reader = typeof db | Transaction;

const tripSince =
  sql<Date>`coalesce(${tripsTable.startedAt}, ${tripsTable.arrivedAt}, ${tripsTable.acceptedAt}, ${tripsTable.matchedAt}, ${tripsTable.createdAt})`.mapWith(tripsTable.createdAt);
const tripNotEnded = (cutoff: Date) => and(inArray(tripsTable.status, [...FORCE_CLOSABLE]), lt(tripSince, cutoff));

const walkUpNotEnded = (cutoff: Date) =>
  and(inArray(walkUpTripsTable.status, [...WALK_UP_OPEN]), lt(walkUpTripsTable.startedAt, cutoff));

/** Until an e-jeep has left there is only the time of the timetable. */
const runSince = sql<Date>`coalesce(${fixedLoopRunsTable.startedAt}, ${fixedLoopRunsTable.departureAt})`.mapWith(fixedLoopRunsTable.departureAt);
const runNotEnded = (cutoff: Date) => and(inArray(fixedLoopRunsTable.status, [...RUN_ACTIVE]), lt(runSince, cutoff));
/** A trip gets its driver when it starts; before that it is the driver of the e-jeep. */
const runDriverId = sql<string | null>`coalesce(${fixedLoopRunsTable.driverId}, ${loopVehiclesTable.driverId})`;

// Outer joins only: a row that is missing somewhere else must not hide a ride that was counted.
const oldestTrips = (reader: Reader, cutoff: Date, limit: number) =>
  reader
    .select({
      id: tripsTable.id,
      status: tripsTable.status,
      passengerId: tripsTable.passengerId,
      driverId: tripsTable.driverId,
      driverName: usersTable.fullName,
      since: tripSince,
    })
    .from(tripsTable)
    .leftJoin(usersTable, eq(usersTable.id, tripsTable.driverId))
    .where(tripNotEnded(cutoff))
    .orderBy(tripSince)
    .limit(limit);

const oldestWalkUps = (reader: Reader, cutoff: Date, limit: number) =>
  reader
    .select({
      id: walkUpTripsTable.id,
      status: walkUpTripsTable.status,
      driverId: walkUpTripsTable.driverId,
      driverName: usersTable.fullName,
      since: walkUpTripsTable.startedAt,
    })
    .from(walkUpTripsTable)
    .leftJoin(usersTable, eq(usersTable.id, walkUpTripsTable.driverId))
    .where(walkUpNotEnded(cutoff))
    .orderBy(walkUpTripsTable.startedAt)
    .limit(limit);

const oldestRuns = (reader: Reader, cutoff: Date, limit: number) =>
  reader
    .select({
      id: fixedLoopRunsTable.id,
      status: fixedLoopRunsTable.status,
      unitLabel: fixedLoopRunsTable.unitLabel,
      driverId: runDriverId,
      driverName: usersTable.fullName,
      since: runSince,
    })
    .from(fixedLoopRunsTable)
    .leftJoin(loopVehiclesTable, eq(loopVehiclesTable.id, fixedLoopRunsTable.vehicleId))
    .leftJoin(usersTable, eq(usersTable.id, runDriverId))
    .where(runNotEnded(cutoff))
    .orderBy(runSince)
    .limit(limit);

const LIST_LIMIT = 200;

/** GET /admin/trips/stuck: at most 200 of each kind, oldest first. */
export async function listRidesNotEnded(cutoff: Date) {
  return {
    trips: await oldestTrips(db, cutoff, LIST_LIMIT),
    walkUps: await oldestWalkUps(db, cutoff, LIST_LIMIT),
    ejeepRuns: await oldestRuns(db, cutoff, LIST_LIMIT),
  };
}

const COUNT = { count: sql<number>`count(*)::int` };

/** GET /admin/waits: how many they are, all of them, and which one began first. */
export async function countRidesNotEnded(cutoff: Date) {
  // One snapshot: a ride that ends in between must not leave a number without its ride.
  return db.transaction(
    async (trx) => {
      const counts = [
        ...(await trx.select(COUNT).from(tripsTable).where(tripNotEnded(cutoff))),
        ...(await trx.select(COUNT).from(walkUpTripsTable).where(walkUpNotEnded(cutoff))),
        ...(await trx.select(COUNT).from(fixedLoopRunsTable).where(runNotEnded(cutoff))),
      ];
      const [oldest] = [
        ...(await oldestTrips(trx, cutoff, 1)).map((ride) => ({ ...ride, kind: "trip" as const })),
        ...(await oldestWalkUps(trx, cutoff, 1)).map((ride) => ({ ...ride, kind: "walk_up" as const })),
        ...(await oldestRuns(trx, cutoff, 1)).map((ride) => ({ ...ride, kind: "ejeep" as const })),
      ].sort((a, b) => a.since.getTime() - b.since.getTime());
      return {
        count: counts.reduce((sum, { count }) => sum + count, 0),
        oldestAt: oldest?.since ?? null,
        oldest: oldest ? { kind: oldest.kind, id: oldest.id, status: oldest.status } : null,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
