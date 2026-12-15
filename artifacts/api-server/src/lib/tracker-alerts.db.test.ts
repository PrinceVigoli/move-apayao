import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * A14 against a real Postgres (migrated schema). Skipped unless
 * TEST_DATABASE_URL points at a disposable database.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const ingest = await import("./iot-ingest");
  const sweeper = await import("./tracker-sweeper");

  const plate = `T-${randomUUID().slice(0, 8)}`.toUpperCase();
  const imei = String(Date.now()).padStart(15, "9").slice(-15);
  const { rows: [vehicle] } = await db.execute<{ id: string }>(
    sql`insert into fleet_vehicles (plate_number, vehicle_type, capacity) values (${plate}, 'e-trike', 4) returning id`,
  );
  const { rows: [device] } = await db.execute<{ id: string }>(
    sql`insert into gps_devices (external_id, vehicle_id, protocol, token_hash, created_at)
        values (${imei}, ${vehicle!.id}, 'traccar', 'unused', now() - interval '2 hours') returning id`,
  );
  const ref = { id: device!.id, externalId: imei, vehicleId: vehicle!.id };
  const openAlerts = async (kind: string) => {
    const { rows } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from tracker_alerts where device_id = ${ref.id} and kind = ${kind} and ended_at is null`,
    );
    return rows[0]!.n;
  };
  const cleanup = () => db.execute(sql`delete from fleet_vehicles where id = ${ref.vehicleId}`);
  return { db, sql, ingest, sweeper, ref, openAlerts, cleanup };
}

test("sweeper opens one silent alert (idempotent) and ingestion closes it", { skip }, async () => {
  const { ingest, sweeper, ref, openAlerts, cleanup } = await setup();
  try {
    await sweeper.sweepTrackerAlerts();
    await sweeper.sweepTrackerAlerts();
    assert.equal(await openAlerts("silent"), 1);
    await ingest.markDeviceSeen(ref.id, {}, new Date());
    assert.equal(await openAlerts("silent"), 0);
    await sweeper.sweepTrackerAlerts();
    assert.equal(await openAlerts("silent"), 0);
  } finally {
    await cleanup();
  }
});

test("power_cut uses hysteresis and ignores out-of-order readings", { skip }, async () => {
  const { ingest, ref, openAlerts, cleanup } = await setup();
  try {
    const t = (s: number) => new Date(Date.UTC(2026, 11, 15, 4, 0, s));
    const now = new Date();
    assert.equal((await ingest.recordPowerReading(ref, { externalVoltage: 8.9, fixTime: t(10) }, now)).opened, true);
    assert.equal(await openAlerts("power_cut"), 1);
    // 9.2 V holds the alert open.
    await ingest.recordPowerReading(ref, { externalVoltage: 9.2, fixTime: t(20) }, now);
    assert.equal(await openAlerts("power_cut"), 1);
    // An older buffered 12 V reading must not close it.
    const late = await ingest.recordPowerReading(ref, { externalVoltage: 12, fixTime: t(5) }, now);
    assert.equal(late.applied, false);
    assert.equal(await openAlerts("power_cut"), 1);
    // 9.5 V closes it.
    assert.equal((await ingest.recordPowerReading(ref, { externalVoltage: 9.5, fixTime: t(30) }, now)).closed, true);
    assert.equal(await openAlerts("power_cut"), 0);
  } finally {
    await cleanup();
  }
});

test("deactivation (sweeper safety net) closes open alerts", { skip }, async () => {
  const { db, sql, sweeper, ref, openAlerts, cleanup } = await setup();
  try {
    await sweeper.sweepTrackerAlerts();
    assert.equal(await openAlerts("silent"), 1);
    await db.execute(sql`update gps_devices set is_active = false where id = ${ref.id}`);
    await sweeper.sweepTrackerAlerts();
    assert.equal(await openAlerts("silent"), 0);
  } finally {
    await cleanup();
  }
});
