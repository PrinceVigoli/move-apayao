import assert from "node:assert/strict";
import test from "node:test";

/** Skipped unless TEST_DATABASE_URL points at a disposable Postgres. */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

test("listFleetVehicles reports driver name and active tracker, and filters", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { db, fleetVehiclesTable, gpsDevicesTable, usersTable, vehicleDriverAssignmentsTable } = await import("@workspace/db");
  const { listFleetVehicles } = await import("./fleet-vehicles");
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [bare] = await db.insert(fleetVehiclesTable).values({ plateNumber: `FV-A-${tag}`, vehicleType: "e-trike" }).returning();
  const [tracked] = await db.insert(fleetVehiclesTable).values({ plateNumber: `FV-B-${tag}`, vehicleType: "e-trike" }).returning();
  const [driver] = await db
    .insert(usersTable)
    .values({ email: `fv-${tag}@test.invalid`, fullName: "Fleet Test Driver" })
    .returning();
  await db.insert(vehicleDriverAssignmentsTable).values({ vehicleId: bare!.id, driverId: driver!.id });
  await db.insert(gpsDevicesTable).values({
    vehicleId: tracked!.id,
    externalId: `9${tag}`.padEnd(15, "0").slice(0, 15),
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

  const without = await listFleetVehicles(true);
  assert.ok(without.some((v) => v.id === bare!.id));
  assert.ok(!without.some((v) => v.id === tracked!.id));
  const plates = all.map((v) => v.plateNumber);
  assert.deepEqual(plates, [...plates].sort());
});
