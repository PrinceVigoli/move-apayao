import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import {
  db,
  driverProfilesTable,
  farePoliciesTable,
  fixedLoopPlacesTable,
  fixedLoopReservationsTable,
  fixedLoopRunsTable,
  fixedLoopServicesTable,
  trikeTerminalsTable,
  tripRatingsTable,
  tripsTable,
  usersTable,
  walkUpTripsTable,
} from "@workspace/db";
import type { AdminScope } from "./admin-scope";
import { DriverNotFound, assertDriverInScope } from "./earnings-db";
import { LEGACY_DEFAULT_FARE_POLICY } from "./fare";
import type { ManilaRange } from "./manila-time";
import { REPORT_SNAPSHOT } from "./reports/common";
import {
  buildEjeepExport,
  buildTrikeExport,
  type EjeepExportRun,
  type TripExportDocument,
  type TrikeExportTrip,
  type WalkUpExportTrip,
} from "./trip-export";

export { DriverNotFound };

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function loadTrikeRows(trx: Transaction, driverId: string, range: ManilaRange) {
  // Explicit columns: no passenger id, name, phone or typed address is ever
  // selected. (The passenger's id appears only inside the rating join.)
  const trips = await trx
    .select({
      id: tripsTable.id,
      completedAt: tripsTable.completedAt,
      terminalName: trikeTerminalsTable.name,
      pickupLat: tripsTable.pickupLat,
      pickupLon: tripsTable.pickupLon,
      dropoffLat: tripsTable.dropoffLat,
      dropoffLon: tripsTable.dropoffLon,
      distanceKm: tripsTable.distanceKm,
      pickupLegKm: tripsTable.pickupLegKm,
      travelledKm: tripsTable.travelledKm,
      travelledKmSource: tripsTable.travelledKmSource,
      passengerCount: tripsTable.passengerCount,
      fareAmount: tripsTable.fareAmount,
      rating: tripRatingsTable.rating,
      policyId: farePoliciesTable.id,
      baseFare: farePoliciesTable.baseFare,
      perKmFare: farePoliciesTable.perKmFare,
      minimumFare: farePoliciesTable.minimumFare,
      extraPassengerFare: farePoliciesTable.extraPassengerFare,
    })
    .from(tripsTable)
    .leftJoin(trikeTerminalsTable, eq(trikeTerminalsTable.id, tripsTable.terminalId))
    // The trip's own policy row, not the active one (Part 18).
    .leftJoin(farePoliciesTable, eq(farePoliciesTable.id, tripsTable.farePolicyId))
    // The passenger's rating of this driver for the trip; unique per (trip, rater).
    .leftJoin(
      tripRatingsTable,
      and(eq(tripRatingsTable.tripId, tripsTable.id), eq(tripRatingsTable.raterId, tripsTable.passengerId)),
    )
    .where(
      and(
        eq(tripsTable.driverId, driverId),
        eq(tripsTable.status, "completed"),
        gte(tripsTable.completedAt, range.start),
        lt(tripsTable.completedAt, range.endExclusive),
      ),
    );
  const W = walkUpTripsTable;
  const walkUps = await trx
    .select({
      id: W.id,
      endedAt: W.endedAt,
      terminalName: trikeTerminalsTable.name,
      startLat: sql<number | null>`ST_Y(${W.startPosition})`,
      startLon: sql<number | null>`ST_X(${W.startPosition})`,
      endLat: sql<number | null>`ST_Y(${W.endPosition})`,
      endLon: sql<number | null>`ST_X(${W.endPosition})`,
      distanceM: W.distanceM,
      distanceSource: W.distanceSource,
      passengerCount: W.passengerCount,
      fare: W.fare,
    })
    .from(W)
    .leftJoin(trikeTerminalsTable, eq(trikeTerminalsTable.id, W.terminalId))
    .where(and(eq(W.driverId, driverId), eq(W.status, "completed"), gte(W.endedAt, range.start), lt(W.endedAt, range.endExclusive)));

  const appTrips: TrikeExportTrip[] = trips.map((t) => ({
    id: t.id,
    completedAt: t.completedAt!,
    terminalName: t.terminalName,
    pickupLat: t.pickupLat,
    pickupLon: t.pickupLon,
    dropoffLat: t.dropoffLat,
    dropoffLon: t.dropoffLon,
    distanceKm: t.distanceKm,
    pickupLegKm: t.pickupLegKm,
    travelledKm: t.travelledKm,
    travelledKmSource: t.travelledKmSource,
    passengerCount: t.passengerCount,
    fareAmount: t.fareAmount,
    rating: t.rating,
    // Task 46 I1 ruling: a null fare_policy_id means the in-code default priced it.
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
  const walkUpRows: WalkUpExportTrip[] = walkUps.map((w) => ({
    id: w.id,
    endedAt: w.endedAt!,
    terminalName: w.terminalName,
    startLat: w.startLat,
    startLon: w.startLon,
    endLat: w.endLat,
    endLon: w.endLon,
    distanceM: w.distanceM,
    distanceSource: w.distanceSource,
    passengerCount: w.passengerCount,
    fare: w.fare == null ? null : Number(w.fare),
  }));
  return { appTrips, walkUpRows };
}

async function loadEjeepRuns(trx: Transaction, driverId: string, range: ManilaRange): Promise<EjeepExportRun[]> {
  const run = fixedLoopRunsTable;
  const runs = await trx
    .select({
      id: run.id,
      serviceName: fixedLoopServicesTable.name,
      direction: run.direction,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      distanceKm: run.distanceKm,
      distanceSource: run.distanceSource,
    })
    .from(run)
    .innerJoin(fixedLoopServicesTable, eq(fixedLoopServicesTable.id, run.serviceId))
    .where(and(eq(run.driverId, driverId), eq(run.status, "completed"), gte(run.endedAt, range.start), lt(run.endedAt, range.endExclusive)));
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
  return runs.map((r) => ({
    id: r.id,
    serviceName: r.serviceName,
    direction: r.direction,
    startedAt: r.startedAt,
    endedAt: r.endedAt!,
    distanceKm: r.distanceKm,
    distanceSource: r.distanceSource,
    places: places.filter((p) => p.runId === r.id),
  }));
}

/**
 * The driver's trip history for `range` as an export document. The service
 * class on the driver's profile picks the layout: e-jeep drivers get runs,
 * trike drivers (both classes) get trips. Everything is read in one read-only
 * snapshot. With `scope`, the admin variant: it has the passengers' ratings,
 * and throws DriverNotFound when the driver is outside the scope. Also throws
 * DriverNotFound for an account with no driver profile.
 */
export async function loadTripExport(
  driverId: string,
  range: ManilaRange,
  generatedAt: Date,
  scope?: AdminScope,
): Promise<TripExportDocument> {
  return db.transaction(async (trx) => {
    if (scope) await assertDriverInScope(trx, driverId, scope);
    const [profile] = await trx
      .select({ fullName: usersTable.fullName, plate: driverProfilesTable.plateNumber, serviceClass: driverProfilesTable.serviceClass })
      .from(driverProfilesTable)
      .innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
      .where(eq(driverProfilesTable.userId, driverId));
    if (!profile) throw new DriverNotFound();
    const driver = { name: profile.fullName?.trim() || "(no name)", plate: profile.plate };
    const period = { from: range.startDate, to: range.endDate };
    if (profile.serviceClass === "ejeep") {
      return buildEjeepExport({ driver, range: period, runs: await loadEjeepRuns(trx, driverId, range), generatedAt });
    }
    const { appTrips, walkUpRows } = await loadTrikeRows(trx, driverId, range);
    return buildTrikeExport({ driver, range: period, trips: appTrips, walkUps: walkUpRows, generatedAt, forOffice: scope != null });
  }, REPORT_SNAPSHOT);
}
