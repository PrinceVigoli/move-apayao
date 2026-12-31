import { eq, sql } from "drizzle-orm";
import {
  db,
  driverProfilesTable,
  farePoliciesTable,
  fixedLoopReservationsTable,
  fixedLoopRunsTable,
  fixedLoopServicesTable,
  trikeTerminalsTable,
  tripsTable,
  usersTable,
} from "@workspace/db";
import { LEGACY_DEFAULT_FARE_POLICY } from "./fare";
import { placeLabel } from "./fixed-loop";
import {
  buildReservationReceipt,
  buildTripReceipt,
  pickDriverIdentity,
  receiptAccess,
  type ReservationReceipt,
  type TripReceipt,
} from "./receipt";

/** A receipt, or why there is none: 404 (missing or not the caller's) or 409 (not completed yet). */
export type ReceiptLookup<T> = { ok: true; receipt: T } | { ok: false; reason: "not_found" | "not_completed" };

/**
 * Reads one trip for its passenger. Explicit columns: the passenger's phone
 * and email are never selected, and the driver is read as a name, plate and
 * class only.
 */
export async function loadTripReceipt(tripId: number, userId: string): Promise<ReceiptLookup<TripReceipt>> {
  const passenger = usersTable;
  const [row] = await db
    .select({
      id: tripsTable.id,
      passengerId: tripsTable.passengerId,
      driverId: tripsTable.driverId,
      driverNameSnapshot: tripsTable.driverNameSnapshot,
      plateSnapshot: tripsTable.plateSnapshot,
      status: tripsTable.status,
      startedAt: tripsTable.startedAt,
      completedAt: tripsTable.completedAt,
      pickupAddress: tripsTable.pickupAddress,
      dropoffAddress: tripsTable.dropoffAddress,
      terminalName: trikeTerminalsTable.name,
      pickupLat: tripsTable.pickupLat,
      pickupLon: tripsTable.pickupLon,
      dropoffLat: tripsTable.dropoffLat,
      dropoffLon: tripsTable.dropoffLon,
      distanceKm: tripsTable.distanceKm,
      pickupLegKm: tripsTable.pickupLegKm,
      passengerCount: tripsTable.passengerCount,
      fareAmount: tripsTable.fareAmount,
      vehicleClass: tripsTable.vehicleClass,
      passengerName: passenger.fullName,
      policyId: farePoliciesTable.id,
      baseFare: farePoliciesTable.baseFare,
      perKmFare: farePoliciesTable.perKmFare,
      minimumFare: farePoliciesTable.minimumFare,
      extraPassengerFare: farePoliciesTable.extraPassengerFare,
    })
    .from(tripsTable)
    .innerJoin(passenger, eq(passenger.id, tripsTable.passengerId))
    .leftJoin(trikeTerminalsTable, eq(trikeTerminalsTable.id, tripsTable.terminalId))
    // The trip's own policy row, not the active one (Part 18).
    .leftJoin(farePoliciesTable, eq(farePoliciesTable.id, tripsTable.farePolicyId))
    .where(eq(tripsTable.id, tripId));

  const access = receiptAccess({ ownerId: row?.passengerId, userId, completed: row?.status === "completed" });
  if (!row || access !== "ok") return { ok: false, reason: access === "ok" ? "not_found" : access };

  // What was stored at completion wins; older trips (null) read the current profile.
  const needsCurrent = !row.driverNameSnapshot?.trim() || !row.plateSnapshot?.trim() || !row.vehicleClass;
  const [driver] = row.driverId && needsCurrent
    ? await db
        .select({ name: usersTable.fullName, plate: driverProfilesTable.plateNumber, serviceClass: driverProfilesTable.serviceClass })
        .from(usersTable)
        .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, usersTable.id))
        .where(eq(usersTable.id, row.driverId))
    : [];

  const identity = pickDriverIdentity({ name: row.driverNameSnapshot, plate: row.plateSnapshot }, driver);
  return {
    ok: true,
    receipt: buildTripReceipt({
      id: row.id,
      passengerName: row.passengerName,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
      pickupAddress: row.pickupAddress,
      dropoffAddress: row.dropoffAddress,
      pickupTerminalName: row.terminalName,
      pickupLat: row.pickupLat,
      pickupLon: row.pickupLon,
      dropoffLat: row.dropoffLat,
      dropoffLon: row.dropoffLon,
      distanceKm: row.distanceKm,
      pickupLegKm: row.pickupLegKm,
      passengerCount: row.passengerCount,
      fareAmount: row.fareAmount,
      // Task 46 I1 ruling: a null fare_policy_id means the in-code default priced it.
      policy:
        row.policyId == null
          ? LEGACY_DEFAULT_FARE_POLICY
          : {
              baseFare: row.baseFare!,
              perKmFare: row.perKmFare!,
              minimumFare: row.minimumFare!,
              extraPassengerFare: row.extraPassengerFare!,
            },
      driverName: identity.name,
      plate: identity.plate,
      vehicleClass: row.vehicleClass ?? driver?.serviceClass ?? null,
    }),
  };
}

/** Reads one e-jeep reservation for its passenger. A walk-in has no passenger account, so it never matches. */
export async function loadReservationReceipt(reservationId: number, userId: string): Promise<ReceiptLookup<ReservationReceipt>> {
  const reservation = fixedLoopReservationsTable;
  const run = fixedLoopRunsTable;
  const [row] = await db
    .select({
      id: reservation.id,
      passengerId: reservation.passengerId,
      status: reservation.status,
      driverNameSnapshot: reservation.driverNameSnapshot,
      pickupIndex: reservation.pickupIndex,
      dropoffIndex: reservation.dropoffIndex,
      pickupKind: reservation.pickupKind,
      dropoffKind: reservation.dropoffKind,
      stops: run.stops,
      serviceDate: run.serviceDate,
      direction: run.direction,
      departureAt: run.departureAt,
      arrivalAt: run.arrivalAt,
      endedAt: run.endedAt,
      // Still on board when somebody ended the trip on the way: the end gives those places back at its own time (closeRun in lib/fixed-loop-boarding.ts).
      cutShort: sql<boolean>`${run.cancelledBy} is not null and exists (
        select 1 from fixed_loop_places p where p.reservation_id = ${reservation.id} and p.released_at = ${run.endedAt})`,
      unitLabel: run.unitLabel,
      runDriverId: run.driverId,
      serviceName: fixedLoopServicesTable.name,
    })
    .from(reservation)
    .innerJoin(run, eq(run.id, reservation.runId))
    .innerJoin(fixedLoopServicesTable, eq(fixedLoopServicesTable.id, run.serviceId))
    .where(eq(reservation.id, reservationId));

  const access = receiptAccess({ ownerId: row?.passengerId, userId, completed: row?.status === "completed" });
  if (!row || access !== "ok") return { ok: false, reason: access === "ok" ? "not_found" : access };

  const [passenger] = await db.select({ name: usersTable.fullName }).from(usersTable).where(eq(usersTable.id, userId));
  // The name stored at completion wins; older reservations (null) read the run's current driver.
  const [driver] = row.runDriverId && !row.driverNameSnapshot?.trim()
    ? await db.select({ name: usersTable.fullName }).from(usersTable).where(eq(usersTable.id, row.runDriverId))
    : [];

  const known = row.dropoffIndex < row.stops.length;
  return {
    ok: true,
    receipt: buildReservationReceipt({
      id: row.id,
      passengerName: passenger?.name ?? null,
      serviceName: row.serviceName,
      direction: row.direction,
      serviceDate: row.serviceDate,
      departureAt: row.departureAt,
      // The run's real end when there is one, else the schedule.
      arrivalAt: row.endedAt ?? row.arrivalAt,
      pickupName: known ? placeLabel(row.stops, row, "pickup") : "—",
      // With the booked stop the receipt would say that the passenger arrived there.
      dropoffName: row.cutShort ? "Trip ended on the way" : known ? placeLabel(row.stops, row, "dropoff") : "—",
      driverName: pickDriverIdentity({ name: row.driverNameSnapshot }, driver).name,
      unitLabel: row.unitLabel,
    }),
  };
}

/** The signed-in account's own email, read fresh. Never taken from a request. */
export async function loadAccountEmail(userId: string): Promise<string | null> {
  const [row] = await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, userId));
  return row?.email ?? null;
}
