import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * A14 and the Traccar bridge against a real Postgres (migrated schema).
 * Skipped unless TEST_DATABASE_URL points at a disposable database.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";
const SECRET = "db-test-traccar-secret-0123456789";

let imeiCounter = 0;
function nextImei(): string {
  imeiCounter += 1;
  return `${String(Date.now()).slice(-12)}${String(imeiCounter).padStart(3, "0")}`;
}

async function setup(protocol = "traccar") {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const ingest = await import("./iot-ingest");
  const sweeper = await import("./tracker-sweeper");

  const plate = `T-${randomUUID().slice(0, 8)}`.toUpperCase();
  const imei = nextImei();
  const { rows: [vehicle] } = await db.execute<{ id: string }>(
    sql`insert into fleet_vehicles (plate_number, vehicle_type, capacity) values (${plate}, 'e-trike', 4) returning id`,
  );
  const { rows: [device] } = await db.execute<{ id: string }>(
    sql`insert into gps_devices (external_id, vehicle_id, protocol, token_hash, created_at)
        values (${imei}, ${vehicle!.id}, ${protocol}, 'unused', now() - interval '2 hours') returning id`,
  );
  const ref = { id: device!.id, externalId: imei, vehicleId: vehicle!.id };
  const openAlerts = async (kind: string) => {
    const { rows } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from tracker_alerts where device_id = ${ref.id} and kind = ${kind} and ended_at is null`,
    );
    return rows[0]!.n;
  };
  const deviceRow = async () => {
    const { rows } = await db.execute<{
      last_seen_at: Date | null;
      last_external_voltage: number | null;
      last_battery_percent: number | null;
    }>(sql`select last_seen_at, last_external_voltage, last_battery_percent from gps_devices where id = ${ref.id}`);
    return rows[0]!;
  };
  const storedPoints = async () => {
    const { rows } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from vehicle_location_points where device_id = ${ref.id}`,
    );
    return rows[0]!.n;
  };
  const cleanup = () => db.execute(sql`delete from fleet_vehicles where id = ${ref.vehicleId}`);
  return { db, sql, ingest, sweeper, ref, openAlerts, deviceRow, storedPoints, cleanup };
}

type Post = (body: unknown) => Promise<{ status: number; json: Record<string, unknown> }>;

async function withBridge<T>(fn: (post: Post) => Promise<T>): Promise<T> {
  process.env.TRACCAR_FORWARD_SECRET = SECRET;
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const post: Post = async (body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/iot/traccar/positions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-traccar-secret": SECRET },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  try {
    return await fn(post);
  } finally {
    server.close();
  }
}

function position(
  imei: string,
  id: number,
  overrides: Record<string, unknown> = {},
  attributes: Record<string, unknown> = { power: 12.6, batteryLevel: 80 },
) {
  return {
    position: {
      id,
      fixTime: new Date(Date.now() - 30_000).toISOString(),
      latitude: 18.0123,
      longitude: 121.1712,
      speed: 5,
      course: 90,
      accuracy: 5,
      valid: true,
      attributes,
      ...overrides,
    },
    device: { uniqueId: imei, name: "DB-TEST" },
  };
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

test("ruling: an https_json_v1 (e-jeep) device never gets a silent alert", { skip }, async () => {
  const { sweeper, openAlerts, cleanup } = await setup("https_json_v1");
  try {
    await sweeper.sweepTrackerAlerts();
    assert.equal(await openAlerts("silent"), 0);
  } finally {
    await cleanup();
  }
});

test("power_cut uses hysteresis and ignores out-of-order readings", { skip }, async () => {
  const { ingest, ref, openAlerts, cleanup } = await setup();
  try {
    const base = Date.now() - 10 * 60_000;
    const t = (s: number) => new Date(base + s * 1000);
    const now = new Date();
    const reading = (v: number, at: Date) => ({ externalVoltage: v, batteryPercent: null, fixTime: at });
    assert.equal((await ingest.recordHealthReading(ref, reading(8.9, t(10)), now)).opened, true);
    assert.equal(await openAlerts("power_cut"), 1);
    // 9.2 V holds the alert open.
    await ingest.recordHealthReading(ref, reading(9.2, t(20)), now);
    assert.equal(await openAlerts("power_cut"), 1);
    // An older buffered 12 V reading must not close it.
    const late = await ingest.recordHealthReading(ref, reading(12, t(5)), now);
    assert.equal(late.applied, false);
    assert.equal(await openAlerts("power_cut"), 1);
    // 9.5 V closes it.
    assert.equal((await ingest.recordHealthReading(ref, reading(9.5, t(30)), now)).closed, true);
    assert.equal(await openAlerts("power_cut"), 0);
  } finally {
    await cleanup();
  }
});

test("a future-skewed fix is stored as now() and doesn't block later readings", { skip }, async () => {
  const { ingest, ref, deviceRow, cleanup } = await setup();
  try {
    const future = new Date(Date.now() + 4 * 60_000);
    await ingest.recordHealthReading(ref, { externalVoltage: 12, batteryPercent: null, fixTime: future }, new Date());
    await new Promise((r) => setTimeout(r, 50));
    const next = await ingest.recordHealthReading(
      ref,
      { externalVoltage: 11, batteryPercent: null, fixTime: new Date() },
      new Date(),
    );
    assert.equal(next.applied, true);
    assert.equal((await deviceRow()).last_external_voltage, 11);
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

test("bridge: a registered device whose protocol is not traccar is rejected", { skip }, async () => {
  const { ref, storedPoints, deviceRow, cleanup } = await setup("https_json_v1");
  try {
    await withBridge(async (post) => {
      const res = await post(position(ref.externalId, 1));
      assert.equal(res.status, 202);
      assert.deepEqual(res.json, { accepted: false, reason: "unknown_device" });
    });
    assert.equal(await storedPoints(), 0);
    assert.equal((await deviceRow()).last_seen_at, null);
  } finally {
    await cleanup();
  }
});

test("bridge: out_of_window answers 202 but still counts the tracker as seen", { skip }, async () => {
  const { ref, storedPoints, deviceRow, openAlerts, sweeper, cleanup } = await setup();
  try {
    await sweeper.sweepTrackerAlerts();
    assert.equal(await openAlerts("silent"), 1);
    await withBridge(async (post) => {
      const old = new Date(Date.now() - 400 * 24 * 3600_000).toISOString();
      const res = await post(position(ref.externalId, 2, { fixTime: old }, { power: 5, batteryLevel: 40 }));
      assert.equal(res.status, 202);
      assert.deepEqual(res.json, { accepted: false, reason: "out_of_window" });
    });
    const row = await deviceRow();
    assert.notEqual(row.last_seen_at, null);
    assert.equal(row.last_external_voltage, null, "out-of-window voltage is not applied");
    assert.equal(row.last_battery_percent, null, "out-of-window battery is not applied");
    assert.equal(await storedPoints(), 0);
    assert.equal(await openAlerts("silent"), 0);
    assert.equal(await openAlerts("power_cut"), 0);
  } finally {
    await cleanup();
  }
});

test("bridge: invalid_fix stores no location but updates health", { skip }, async () => {
  const { ref, storedPoints, deviceRow, openAlerts, cleanup } = await setup();
  try {
    await withBridge(async (post) => {
      const res = await post(position(ref.externalId, 3, { valid: false }, { power: 8.2, batteryLevel: 55 }));
      assert.equal(res.status, 202);
      assert.deepEqual(res.json, { accepted: true, stored: false, reason: "invalid_fix" });
    });
    const row = await deviceRow();
    assert.notEqual(row.last_seen_at, null);
    assert.equal(row.last_external_voltage, 8.2);
    assert.equal(row.last_battery_percent, 55);
    assert.equal(await storedPoints(), 0);
    assert.equal(await openAlerts("power_cut"), 1);
  } finally {
    await cleanup();
  }
});

test("bridge: a duplicate is not stored twice; power applies once; a missing battery doesn't clear it", { skip }, async () => {
  const { ref, storedPoints, deviceRow, openAlerts, cleanup } = await setup();
  try {
    await withBridge(async (post) => {
      const body = position(ref.externalId, 4, {}, { power: 8.5, batteryLevel: 70 });
      const first = await post(body);
      assert.equal(first.status, 202);
      assert.equal(first.json.stored, true);
      assert.equal(first.json.duplicate, false);
      const second = await post(body);
      assert.equal(second.status, 202);
      assert.equal(second.json.stored, false);
      assert.equal(second.json.duplicate, true);
      // A newer packet without batteryLevel must not clear the stored battery.
      const newer = position(ref.externalId, 5, { fixTime: new Date().toISOString() }, { power: 8.4 });
      assert.equal((await post(newer)).json.stored, true);
    });
    assert.equal(await storedPoints(), 2);
    assert.equal(await openAlerts("power_cut"), 1);
    const row = await deviceRow();
    assert.equal(row.last_external_voltage, 8.4);
    assert.equal(row.last_battery_percent, 70);
  } finally {
    await cleanup();
  }
});
