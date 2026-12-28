import { and, eq, gte, inArray, sql, type SQL } from "drizzle-orm";
import {
  db,
  driverProfilesTable,
  subscriptionsTable,
  tripsTable,
  usersTable,
  fixedLoopServicesTable,
  loopVehiclesTable,
  walkUpTripsTable,
} from "@workspace/db";

import { ON_DEMAND_CLASSES, type ServiceClass } from "./service-class";
import { DISPATCH_LOCATION_FRESH_MS } from "./freshness";
import { DRIVER_ACTIVE } from "./trip-status";
import { WALK_UP_OPEN } from "./walk-up";

export const DRIVER_LOCATION_FRESHNESS_MS = DISPATCH_LOCATION_FRESH_MS;

const hasCurrentSubscription = sql<boolean>`exists (
  select 1
  from ${subscriptionsTable}
  where ${subscriptionsTable.userId} = ${driverProfilesTable.userId}
    and ${subscriptionsTable.status} = 'active'
    and ${subscriptionsTable.startsAt} <= now()
    and ${subscriptionsTable.expiresAt} > now()
)`;

/** Trip statuses during which the driver is busy and cannot be dispatched or queued. */
export const DRIVER_BUSY_TRIP_STATUSES = DRIVER_ACTIVE;

/**
 * No active trip and no open walk-up (A5): a driver carrying walk-up
 * passengers must never be re-added to dispatch, e.g. by going online.
 */
const hasNoActiveTrip = sql<boolean>`not exists (
  select 1
  from ${tripsTable}
  where ${tripsTable.driverId} = ${driverProfilesTable.userId}
    and ${inArray(tripsTable.status, [...DRIVER_BUSY_TRIP_STATUSES])}
) and not exists (
  select 1
  from ${walkUpTripsTable}
  where ${walkUpTripsTable.driverId} = ${driverProfilesTable.userId}
    and ${inArray(walkUpTripsTable.status, [...WALK_UP_OPEN])}
)`;

type EligibilityOptions = {
  requireAvailable?: boolean;
  requireFreshLocation?: boolean;
  classes?: ServiceClass[];
};

/**
 * Whether a driver can be sent a passenger, as a condition on
 * driver_profiles joined with users; null when nobody can be.
 */
export function eligibleDriver(options: EligibilityOptions = {}): SQL | null {
  // Only on-demand classes (c-trikes) are ever dispatchable: e-trikes run
  // fixed LGU routes and e-jeeps fixed loops. A requested class list can only
  // narrow this; an empty intersection matches nobody (inArray with [] would
  // be invalid SQL).
  const classes = ON_DEMAND_CLASSES.filter((c) => !options.classes || options.classes.includes(c));
  if (classes.length === 0) return null;
  const requireAvailable = options.requireAvailable ?? true;
  const requireFreshLocation = options.requireFreshLocation ?? true;
  const filters = [
    eq(driverProfilesTable.approvalStatus, "approved"),
    eq(driverProfilesTable.isOnShift, true),
    eq(usersTable.isActive, true),
    eq(usersTable.role, "driver"),
    hasCurrentSubscription,
    hasNoActiveTrip,
    inArray(driverProfilesTable.serviceClass, classes),
    sql<boolean>`not exists (
      select 1 from ${fixedLoopServicesTable}
      inner join ${loopVehiclesTable} on ${fixedLoopServicesTable.vehicleId} = ${loopVehiclesTable.id}
      where ${loopVehiclesTable.driverId} = ${driverProfilesTable.userId}
    )`,
  ];
  if (requireAvailable) filters.push(eq(driverProfilesTable.isAvailable, true));
  if (requireFreshLocation) {
    filters.push(
      gte(
        driverProfilesTable.lastLocationAt,
        new Date(Date.now() - DRIVER_LOCATION_FRESHNESS_MS),
      ),
    );
  }
  return and(...filters)!;
}

/**
 * PostgreSQL is the authority for dispatch eligibility. Redis is only a fast
 * spatial candidate index and may contain stale members after a network
 * failure, process crash, approval change, or expired subscription.
 */
export async function getEligibleDriverProfiles(
  driverIds: string[],
  options: EligibilityOptions = {},
  /** Inside a transaction: its own connection, so that it does not wait for a second one. */
  reader: Pick<typeof db, "select"> = db,
) {
  const eligible = eligibleDriver(options);
  if (driverIds.length === 0 || !eligible) return [];
  return reader
    .select({
      userId: driverProfilesTable.userId,
      capacity: driverProfilesTable.capacity,
      serviceClass: driverProfilesTable.serviceClass,
      currentLat: driverProfilesTable.currentLat,
      currentLon: driverProfilesTable.currentLon,
    })
    .from(driverProfilesTable)
    .innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
    .where(and(inArray(driverProfilesTable.userId, driverIds), eligible));
}

export async function getEligibleDriverProfile(driverId: string) {
  const profiles = await getEligibleDriverProfiles([driverId], {
    requireAvailable: false,
    requireFreshLocation: true,
  });
  return profiles[0] ?? null;
}
