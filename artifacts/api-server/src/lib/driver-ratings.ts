import { and, eq, sql } from "drizzle-orm";
import { db, fixedLoopReservationRatingsTable, tripRatingsTable, tripsTable } from "@workspace/db";

/** What passengers gave this driver, c-trike and e-jeep rides together. */
export async function driverRatingSummary(driverId: string): Promise<{ count: number; average: number | null }> {
  const [[ctrike], [ejeep]] = await Promise.all([
    db
      .select({
        count: sql<number>`count(*)::int`,
        sum: sql<number>`coalesce(sum(${tripRatingsTable.rating}), 0)::int`,
      })
      .from(tripRatingsTable)
      .innerJoin(tripsTable, eq(tripsTable.id, tripRatingsTable.tripId))
      .where(
        and(
          eq(tripRatingsTable.rateeId, driverId),
          eq(tripsTable.driverId, driverId),
          eq(tripRatingsTable.raterId, tripsTable.passengerId),
        ),
      ),
    db
      .select({
        count: sql<number>`count(*)::int`,
        sum: sql<number>`coalesce(sum(${fixedLoopReservationRatingsTable.rating}), 0)::int`,
      })
      .from(fixedLoopReservationRatingsTable)
      .where(eq(fixedLoopReservationRatingsTable.driverId, driverId)),
  ]);
  const count = (ctrike?.count ?? 0) + (ejeep?.count ?? 0);
  return { count, average: count > 0 ? ((ctrike?.sum ?? 0) + (ejeep?.sum ?? 0)) / count : null };
}
