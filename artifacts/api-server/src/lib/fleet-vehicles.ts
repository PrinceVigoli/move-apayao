import { and, asc, eq, exists, isNull, not } from "drizzle-orm";
import {
  db,
  fleetVehiclesTable,
  gpsDevicesTable,
  usersTable,
  vehicleDriverAssignmentsTable,
} from "@workspace/db";

export const FLEET_VEHICLE_LIMIT = 1000;

/** `?withoutTracker=true` -> true. Anything else (or absent) -> false; other values are invalid. */
export function parseWithoutTracker(value: unknown): { ok: true; value: boolean } | { ok: false } {
  if (value === undefined) return { ok: true, value: false };
  if (value === "true") return { ok: true, value: true };
  if (value === "false") return { ok: true, value: false };
  return { ok: false };
}

export async function listFleetVehicles(withoutTracker: boolean) {
  const activeTracker = exists(
    db
      .select({ one: gpsDevicesTable.id })
      .from(gpsDevicesTable)
      .where(and(eq(gpsDevicesTable.vehicleId, fleetVehiclesTable.id), eq(gpsDevicesTable.isActive, true))),
  );
  return db
    .select({
      id: fleetVehiclesTable.id,
      plateNumber: fleetVehiclesTable.plateNumber,
      label: fleetVehiclesTable.label,
      vehicleType: fleetVehiclesTable.vehicleType,
      isActive: fleetVehiclesTable.isActive,
      assignedDriverName: usersTable.fullName,
      hasActiveTracker: activeTracker.mapWith(Boolean),
    })
    .from(fleetVehiclesTable)
    .leftJoin(
      vehicleDriverAssignmentsTable,
      and(
        eq(vehicleDriverAssignmentsTable.vehicleId, fleetVehiclesTable.id),
        isNull(vehicleDriverAssignmentsTable.unassignedAt),
      ),
    )
    .leftJoin(usersTable, eq(usersTable.id, vehicleDriverAssignmentsTable.driverId))
    .where(withoutTracker ? not(activeTracker) : undefined)
    .orderBy(asc(fleetVehiclesTable.plateNumber))
    .limit(FLEET_VEHICLE_LIMIT);
}
