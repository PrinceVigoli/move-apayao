import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/** Skipped unless TEST_DATABASE_URL points at a disposable, migrated Postgres. */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

test("listFleetVehicles reports driver name and active tracker, and filters", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { db, fleetVehiclesTable, gpsDevicesTable, usersTable, vehicleDriverAssignmentsTable } = await import("@workspace/db");
  const { eq, inArray } = await import("drizzle-orm");
  const { listFleetVehicles } = await import("./fleet-vehicles");
  const tag = randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();
  const vehicleIds: string[] = [];
  let userId: string | undefined;
  try {
    // Plates differ only in the last ASCII digit, so their order doesn't depend on collation.
    const [bare, tracked, inactive] = await db
      .insert(fleetVehiclesTable)
      .values([
        { plateNumber: `FV-${tag}-1`, vehicleType: "e-trike" },
        { plateNumber: `FV-${tag}-2`, vehicleType: "e-trike" },
        { plateNumber: `FV-${tag}-3`, vehicleType: "e-trike", isActive: false },
      ])
      .returning();
    vehicleIds.push(bare!.id, tracked!.id, inactive!.id);
    const [driver] = await db
      .insert(usersTable)
      .values({ email: `fv-${tag}@test.invalid`, fullName: "Fleet Test Driver" })
      .returning();
    userId = driver!.id;
    await db.insert(vehicleDriverAssignmentsTable).values({ vehicleId: bare!.id, driverId: driver!.id });
    await db.insert(gpsDevicesTable).values({
      vehicleId: tracked!.id,
      externalId: `9${tag}00`.slice(0, 15),
      tokenHash: `hash-${tag}`,
      protocol: "traccar",
    });

    const all = await listFleetVehicles(false);
    const a = all.find((v) => v.id === bare!.id)!;
    const b = all.find((v) => v.id === tracked!.id)!;
    assert.equal(a.assignedDriverName, "Fleet Test Driver");
    assert.equal(a.hasActiveTracker, false);
    assert.equal(b.assignedDriverName, null);
    assert.equal(b.hasActiveTracker, true);
    const ids = all.map((v) => v.id);
    assert.ok(ids.indexOf(bare!.id) < ids.indexOf(tracked!.id), "sorted by plate");
    assert.ok(all.some((v) => v.id === inactive!.id), "unfiltered list keeps inactive vehicles");

    const without = await listFleetVehicles(true);
    assert.ok(without.some((v) => v.id === bare!.id));
    assert.ok(!without.some((v) => v.id === tracked!.id), "vehicle with an active tracker is excluded");
    assert.ok(!without.some((v) => v.id === inactive!.id), "inactive vehicle is excluded");
  } finally {
    if (vehicleIds.length) {
      await db.delete(gpsDevicesTable).where(inArray(gpsDevicesTable.vehicleId, vehicleIds));
      await db.delete(vehicleDriverAssignmentsTable).where(inArray(vehicleDriverAssignmentsTable.vehicleId, vehicleIds));
      await db.delete(fleetVehiclesTable).where(inArray(fleetVehiclesTable.id, vehicleIds));
    }
    if (userId) await db.delete(usersTable).where(eq(usersTable.id, userId));
  }
});
