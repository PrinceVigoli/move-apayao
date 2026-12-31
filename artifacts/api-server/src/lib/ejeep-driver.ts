import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { auditLogsTable, db, driverProfilesTable, fixedLoopRunsTable as runs, fixedLoopServicesTable as services, loopVehiclesTable, usersTable } from "@workspace/db";
import { withDriverLock } from "./driver-lock";
import { tellDriver, type DriverToCall } from "./ejeep-tell";
import { driverHasIt, driverLostIt } from "./ejeep-words";
import { FixedLoopError, operatorOf, operatorProblem, type Transaction } from "./fixed-loop";
import { publishFixedLoopChange } from "./fixed-loop-live";
import { FIXED_LOOP_KEY } from "./fixed-loop-schedule";
import { lockService } from "./fixed-loop-stops-db";
import { isUniqueViolation } from "./pg-errors";
import { Outbox } from "./push-queue";
import { RUN_ACTIVE } from "./run-status";

/** Who drives the e-jeep. Every driver has an own account; one of them has the e-jeep at a time. */

/** GET /admin/fixed-loop/drivers: who else could have it. */
export async function otherEjeepDrivers() {
  const [present] = await db.select({ driverId: loopVehiclesTable.driverId }).from(services)
    .innerJoin(loopVehiclesTable, eq(services.vehicleId, loopVehiclesTable.id)).where(eq(services.key, FIXED_LOOP_KEY));
  if (!present) throw new FixedLoopError(404, "The e-jeep service has not been set up yet.");
  // The same rule as operatorProblem.
  return db.select({ id: usersTable.id, name: usersTable.fullName, phone: usersTable.phone, onDuty: driverProfilesTable.isOnShift }).from(usersTable)
    .innerJoin(driverProfilesTable, eq(driverProfilesTable.userId, usersTable.id))
    .where(and(
      eq(usersTable.isActive, true), eq(usersTable.role, "driver"), eq(driverProfilesTable.approvalStatus, "approved"),
      eq(driverProfilesTable.serviceClass, "ejeep"), ne(usersTable.id, present.driverId)))
    .orderBy(sql`lower(${usersTable.fullName}) nulls last`, asc(usersTable.id));
}

const hasVehicle = () => new FixedLoopError(409, "This driver has another vehicle.", "DRIVER_HAS_VEHICLE");

/**
 * PUT /admin/fixed-loop/driver. Only the driver of the vehicle changes: trips,
 * bookings and stops stay. Not while a trip is on the road: its driver could
 * not end it any more. `expectedDriverId` is who had it on the page of the
 * office, so that an old page undoes nothing.
 */
export async function changeEjeepDriver(actorId: string, { driverId, expectedDriverId }: { driverId: string; expectedDriverId: string }) {
  const outbox = new Outbox();
  try {
    const { serviceId, answer } = await db.transaction(async (tx) => {
      // Before the service row, as everywhere: revoking an approval and changing the class take it too.
      await withDriverLock(tx, driverId);
      const service = await lockService(tx, FIXED_LOOP_KEY);
      const before = await operatorOf(tx, service.vehicleId);
      if (before.driverId === driverId) return { serviceId: service.id, answer: { changed: false, driver: await tellDriver(tx, outbox, driverId, null), before: null as DriverToCall | null } };
      if (before.driverId !== expectedDriverId) throw new FixedLoopError(409, `${before.name ?? "Another driver"} has the e-jeep now. Look at the page again.`, "DRIVER_CHANGED");
      const [onTheRoad] = await tx.select({ id: runs.id }).from(runs).where(and(eq(runs.vehicleId, service.vehicleId), eq(runs.status, "on_route"))).limit(1);
      if (onTheRoad) throw new FixedLoopError(409, "A trip is on the road. The e-jeep can get another driver when it has ended.", "TRIP_ON_THE_ROAD");

      const [next] = await tx.select({
        active: usersTable.isActive, role: usersTable.role, approval: driverProfilesTable.approvalStatus, serviceClass: driverProfilesTable.serviceClass,
        onDuty: driverProfilesTable.isOnShift,
      }).from(usersTable).leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, usersTable.id)).where(eq(usersTable.id, driverId));
      if (!next || operatorProblem(next)) throw new FixedLoopError(400, "Choose an approved e-jeep driver.", "NOT_EJEEP_DRIVER");
      const [other] = await tx.select({ id: loopVehiclesTable.id }).from(loopVehiclesTable).where(eq(loopVehiclesTable.driverId, driverId)).limit(1);
      if (other) throw hasVehicle();

      const now = new Date();
      await tx.update(loopVehiclesTable).set({ driverId, driverSince: now, updatedAt: now }).where(eq(loopVehiclesTable.id, service.vehicleId));
      await tx.insert(auditLogsTable).values({
        actorUserId: actorId, targetUserId: driverId, action: "fixed_loop.driver_changed",
        metadata: { vehicleId: service.vehicleId, driverId, previousDriverId: before.driverId },
      });
      return {
        serviceId: service.id,
        answer: {
          changed: true, driver: await tellDriver(tx, outbox, driverId, driverHasIt({ enabled: service.enabled, onDuty: next.onDuty ?? false })),
          before: await tellDriver(tx, outbox, before.driverId, driverLostIt(before.onShift ?? false)) as DriverToCall | null,
        },
      };
    });
    outbox.send();
    if (answer.changed) void publishFixedLoopChange(serviceId, 0);
    return answer;
  } catch (error) {
    // Given another vehicle in this very second.
    throw isUniqueViolation(error) ? hasVehicle() : error;
  }
}

/**
 * A trip of this driver's e-jeep that people are on, or are getting on. Also one
 * that nobody has started: it has no driver of its own yet.
 */
export async function hasEjeepTripUnderWay(tx: Transaction, driverId: string): Promise<number | null> {
  const [run] = await tx.select({ id: runs.id }).from(runs).innerJoin(loopVehiclesTable, eq(loopVehiclesTable.id, runs.vehicleId))
    .where(and(eq(loopVehiclesTable.driverId, driverId), inArray(runs.status, [...RUN_ACTIVE]))).limit(1);
  return run?.id ?? null;
}
