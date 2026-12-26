import { and, eq, inArray, type SQL } from "drizzle-orm";
import { tripsTable } from "@workspace/db";
import { DRIVER_ACTIVE, PASSENGER_ACTIVE } from "./trip-status";
import type { TripViewer } from "./trip-view";

/** `?open=true` asks for the rides that are not over. Anything else, also "false", is the whole list. */
export function wantsOpenTrips(query: Record<string, unknown>): boolean {
  return query.open === "true";
}

/**
 * The rides in GET /trips: every ride for an admin, the ones assigned to them
 * for a driver, the ones they booked for a passenger. The driver app asks for
 * the open ones every few seconds, so the statuses are those of the partial
 * unique indexes on open rides: Postgres does not read the whole history.
 */
export function tripListWhere(viewer: TripViewer, userId: string, openOnly: boolean): SQL | undefined {
  const mine = viewer === "admin" ? undefined : eq(viewer === "driver" ? tripsTable.driverId : tripsTable.passengerId, userId);
  // A ride that is still searching has no driver, so no driver misses it here.
  const open = viewer === "driver" ? DRIVER_ACTIVE : PASSENGER_ACTIVE;
  return and(mine, openOnly ? inArray(tripsTable.status, [...open]) : undefined);
}
