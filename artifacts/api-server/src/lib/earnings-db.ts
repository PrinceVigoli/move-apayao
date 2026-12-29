import { and, eq, gte, inArray, lt } from "drizzle-orm";
import {
  db,
  driverProfilesTable,
  farePoliciesTable,
  fixedLoopPlacesTable,
  fixedLoopReservationsTable,
  fixedLoopRunsTable,
  tripsTable,
  walkUpTripsTable,
} from "@workspace/db";
import { driverScopeCondition, canActOnDriver, type AdminScope } from "./admin-scope";
import {
  buildEarnings,
  buildWorkSummary,
  type AppTripRow,
  type EarningsResult,
  type WalkUpRow,
  type WorkSummaryResult,
} from "./earnings";
import type { ManilaRange } from "./manila-time";
import { LEGACY_DEFAULT_FARE_POLICY } from "./fare";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Rule 19: every row and every total from one read-only snapshot. */
const SNAPSHOT = { isolationLevel: "repeatable read", accessMode: "read only" } as const;

/** Out of scope or not a driver: the admin routes answer 404 (rule 21). */
export class DriverNotFound extends Error {}

/**
 * Rule 21: a municipal admin may read only their own town's drivers. Checked
 * in SQL inside the same snapshot as the rows, then again in JS (defence in
 * depth, as GET /admin/drivers/:id).
 */
export async function assertDriverInScope(trx: Transaction, driverId: string, scope: AdminScope): Promise<void> {
  const [driver] = await trx
    .select({ municipality: driverProfilesTable.municipality })
    .from(driverProfilesTable)
    .where(and(eq(driverProfilesTable.userId, driverId), driverScopeCondition(scope, driverProfilesTable.municipality)));
  if (!driver || !canActOnDriver(scope, driver.municipality)) throw new DriverNotFound();
}

async function loadEarningsRows(trx: Transaction, driverId: string, range: ManilaRange) {
  // Explicit columns: no passenger id, name or phone ever leaves this query.
  const trips = await trx
    .select({
      id: tripsTable.id,
      completedAt: tripsTable.completedAt,
      pickupAddress: tripsTable.pickupAddress,
      dropoffAddress: tripsTable.dropoffAddress,
      distanceKm: tripsTable.distanceKm,
      pickupLegKm: tripsTable.pickupLegKm,
      travelledKm: tripsTable.travelledKm,
      travelledKmSource: tripsTable.travelledKmSource,
      passengerCount: tripsTable.passengerCount,
      fareAmount: tripsTable.fareAmount,
      policyId: farePoliciesTable.id,
      baseFare: farePoliciesTable.baseFare,
      perKmFare: farePoliciesTable.perKmFare,
      minimumFare: farePoliciesTable.minimumFare,
      extraPassengerFare: farePoliciesTable.extraPassengerFare,
    })
    .from(tripsTable)
    // The trip's own policy row, not the active one (Part 18).
    .leftJoin(farePoliciesTable, eq(farePoliciesTable.id, tripsTable.farePolicyId))
    .where(
      and(
        eq(tripsTable.driverId, driverId),
        // Cancelled trips are excluded; no cancellation fee exists (Part 23).
        eq(tripsTable.status, "completed"),
        gte(tripsTable.completedAt, range.start),
        lt(tripsTable.completedAt, range.endExclusive),
      ),
    );
  const walkUps = await trx
    .select({
      id: walkUpTripsTable.id,
      endedAt: walkUpTripsTable.endedAt,
      distanceM: walkUpTripsTable.distanceM,
      distanceSource: walkUpTripsTable.distanceSource,
      passengerCount: walkUpTripsTable.passengerCount,
      fare: walkUpTripsTable.fare,
    })
    .from(walkUpTripsTable)
    .where(
      and(
        eq(walkUpTripsTable.driverId, driverId),
        eq(walkUpTripsTable.status, "completed"),
        gte(walkUpTripsTable.endedAt, range.start),
        lt(walkUpTripsTable.endedAt, range.endExclusive),
      ),
    );
  const appTrips: AppTripRow[] = trips.map((t) => ({
    id: t.id,
    completedAt: t.completedAt!,
    pickupAddress: t.pickupAddress,
    dropoffAddress: t.dropoffAddress,
    distanceKm: t.distanceKm,
    pickupLegKm: t.pickupLegKm,
    travelledKm: t.travelledKm,
    travelledKmSource: t.travelledKmSource,
    passengerCount: t.passengerCount,
    fareAmount: t.fareAmount,
    // I1 ruling: a null fare_policy_id means booking priced the trip with the
    // in-code default, so break it down with the frozen legacy snapshot.
    // fareBreakdown(trip, null) itself stays all-unexplained.
    policy:
      t.policyId == null
        ? LEGACY_DEFAULT_FARE_POLICY
        : {
            baseFare: t.baseFare!,
            perKmFare: t.perKmFare!,
            minimumFare: t.minimumFare!,
            extraPassengerFare: t.extraPassengerFare!,
          },
  }));
  const walkUpRows: WalkUpRow[] = walkUps.map((w) => ({
    id: w.id,
    endedAt: w.endedAt!,
    distanceM: w.distanceM,
    distanceSource: w.distanceSource,
    passengerCount: w.passengerCount,
    fare: w.fare == null ? null : Number(w.fare),
  }));
  return { appTrips, walkUps: walkUpRows };
}

async function loadWorkRows(trx: Transaction, driverId: string, range: ManilaRange) {
  const runs = await trx
    .select({
      id: fixedLoopRunsTable.id,
      startedAt: fixedLoopRunsTable.startedAt,
      endedAt: fixedLoopRunsTable.endedAt,
      distanceKm: fixedLoopRunsTable.distanceKm,
      distanceSource: fixedLoopRunsTable.distanceSource,
    })
    .from(fixedLoopRunsTable)
    .where(
      and(
        eq(fixedLoopRunsTable.driverId, driverId),
        eq(fixedLoopRunsTable.status, "completed"),
        gte(fixedLoopRunsTable.endedAt, range.start),
        lt(fixedLoopRunsTable.endedAt, range.endExclusive),
      ),
    );
  const runIds = runs.map((r) => r.id);
  const places = runIds.length
    ? await trx
        .select({
          runId: fixedLoopReservationsTable.runId,
          reservationId: fixedLoopPlacesTable.reservationId,
          placeType: fixedLoopPlacesTable.placeType,
          placeNumber: fixedLoopPlacesTable.placeNumber,
        })
        .from(fixedLoopReservationsTable)
        .innerJoin(fixedLoopPlacesTable, eq(fixedLoopPlacesTable.reservationId, fixedLoopReservationsTable.id))
        .where(
          and(
            inArray(fixedLoopReservationsTable.runId, runIds),
            // Riders who were carried: not cancelled or no-show (C10).
            eq(fixedLoopReservationsTable.status, "completed"),
          ),
        )
    : [];
  return { runs: runs.map((r) => ({ ...r, endedAt: r.endedAt! })), places };
}

export interface EarningsPage {
  offset?: number;
  limit?: number;
}

/**
 * A driver's Trike earnings for `range`. With `scope`, the admin variant:
 * throws DriverNotFound when the driver is outside it, and leaves out for a
 * town where the passengers got off.
 */
export async function getDriverEarnings(
  driverId: string,
  range: ManilaRange,
  page: EarningsPage,
  scope?: AdminScope,
): Promise<EarningsResult> {
  const rows = await db.transaction(async (trx) => {
    if (scope) await assertDriverInScope(trx, driverId, scope);
    return loadEarningsRows(trx, driverId, range);
  }, SNAPSHOT);
  // onlineMinutes: availability sessions are not recorded, so null (Part 18).
  return buildEarnings({ range, ...rows, onlineMinutes: null, ...page, hideDropoff: scope?.kind === "municipality" });
}

/** A driver's E-Jeep work summary for `range`; `scope` as getDriverEarnings. */
export async function getDriverWorkSummary(
  driverId: string,
  range: ManilaRange,
  scope?: AdminScope,
): Promise<WorkSummaryResult> {
  const rows = await db.transaction(async (trx) => {
    if (scope) await assertDriverInScope(trx, driverId, scope);
    return loadWorkRows(trx, driverId, range);
  }, SNAPSHOT);
  return buildWorkSummary({ range, ...rows });
}
