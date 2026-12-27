import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * Migration 0032 (release 2) against a real Postgres. Skipped unless
 * TEST_DATABASE_URL points at a disposable database. Each case runs in a
 * transaction that is rolled back, so it leaves no rows behind.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const CHECK = "23514";
const UNIQUE = "23505";

class Rollback extends Error {}

async function inRolledBackTx(fn: (tx: any, sql: typeof import("drizzle-orm").sql) => Promise<void>) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  try {
    await db.transaction(async (tx) => {
      await fn(tx, sql);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

/** Runs `stmt` inside a savepoint and returns the Postgres error code it raised, or null. */
async function codeOf(tx: any, sql: any, stmt: any): Promise<string | null> {
  await tx.execute(sql`savepoint probe`);
  try {
    await tx.execute(stmt);
    await tx.execute(sql`release savepoint probe`);
    return null;
  } catch (error: any) {
    await tx.execute(sql`rollback to savepoint probe`);
    return error?.code ?? error?.cause?.code ?? null;
  }
}

async function user(tx: any, sql: any, role = "passenger") {
  const email = `release2-${randomUUID()}@example.test`;
  const { rows: [row] } = await tx.execute(sql`insert into users (email, role, full_name) values (${email}, ${role}, 'Test') returning id`);
  return row.id as string;
}

async function markDeleted(tx: any, sql: any, id: string) {
  await tx.execute(sql`update users set deleted_at = now(), is_active = false, password_hash = null, phone = null, full_name = null, avatar_url = null where id = ${id}`);
}

/** An insert that names only columns the old server knows. */
async function trip(tx: any, sql: any, driverId: string | null = null) {
  const passengerId = await user(tx, sql);
  const { rows: [row] } = await tx.execute(sql`
    insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, fare_amount, distance_km)
    values (${passengerId}, ${driverId}, 18.2, 121.4, 18.3, 121.5, ${driverId ? "accepted" : "requested"}, 45, 2) returning *`);
  return row;
}

async function message(tx: any, sql: any, tripRow: any, driverId: string) {
  const { rows: [row] } = await tx.execute(sql`
    insert into trip_messages (trip_id, driver_id, sender_id, sender_role, kind, body, client_message_id)
    values (${tripRow.id}, ${driverId}, ${tripRow.passenger_id}, 'passenger', 'text', 'Hello', ${randomUUID()}) returning *`);
  return row;
}

async function loopRun(tx: any, sql: any) {
  const driverId = await user(tx, sql, "driver");
  const { rows: [route] } = await tx.execute(sql`insert into loop_routes (name) values ('R') returning id`);
  const { rows: [vehicle] } = await tx.execute(sql`insert into loop_vehicles (route_id, driver_id) values (${route.id}, ${driverId}) returning id`);
  const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }, { key: "c", name: "C" }]);
  const { rows: [service] } = await tx.execute(sql`
    insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
    values (${randomUUID()}, 'S', ${vehicle.id}, 'Unit 1', ${stops}::jsonb, ${stops}::jsonb) returning *`);
  const run = async (hour: number) => {
    const { rows: [row] } = await tx.execute(sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops)
      values (${service.id}, ${vehicle.id}, 'Unit 1', '2031-01-01', 'to_asc',
        timestamptz '2031-01-01 00:00+00' + make_interval(hours => ${hour}), timestamptz '2031-01-01 01:00+00' + make_interval(hours => ${hour}), ${stops}::jsonb)
      returning id`);
    return row.id as number;
  };
  return { driverId, routeId: route.id as number, service, runId: await run(1), otherRunId: await run(3) };
}

async function reservation(tx: any, sql: any, runId: number) {
  const passengerId = await user(tx, sql);
  const { rows: [row] } = await tx.execute(sql`
    insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index)
    values (${runId}, ${passengerId}, ${passengerId}, ${randomUUID()}, 0, 2) returning *`);
  return row;
}

test("an old-style trip insert reads back with no release 2 data", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const row = await trip(tx, sql);
    for (const column of ["pickup_leg_km", "pickup_leg_source", "estimated_fare_amount", "estimated_pickup_leg_km", "fare_confirm_status", "fare_confirm_expires_at"]) {
      assert.equal(row[column], null, column);
    }
    assert.equal(row.fare_confirm_supported, false);
  });
});

test("trip numbers are never negative and the leg source is a known one", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const { id } = await trip(tx, sql);
    for (const column of ["pickup_leg_km", "estimated_fare_amount", "estimated_pickup_leg_km"]) {
      const name = sql.identifier(column);
      assert.equal(await codeOf(tx, sql, sql`update trips set ${name} = -0.1 where id = ${id}`), CHECK, column);
      assert.equal(await codeOf(tx, sql, sql`update trips set ${name} = 0 where id = ${id}`), null, column);
    }
    assert.equal(await codeOf(tx, sql, sql`update trips set pickup_leg_source = 'google' where id = ${id}`), CHECK);
    assert.equal(await codeOf(tx, sql, sql`update trips set pickup_leg_source = 'straight_line' where id = ${id}`), null);
    assert.equal(await codeOf(tx, sql, sql`update trips set pickup_leg_source = 'osrm' where id = ${id}`), null);
  });
});

test("the fare question's status and expiry are set together", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const { id } = await trip(tx, sql);
    assert.equal(await codeOf(tx, sql, sql`update trips set fare_confirm_status = 'pending' where id = ${id}`), CHECK);
    assert.equal(await codeOf(tx, sql, sql`update trips set fare_confirm_expires_at = now() where id = ${id}`), CHECK);
    assert.equal(await codeOf(tx, sql, sql`update trips set fare_confirm_status = 'maybe', fare_confirm_expires_at = now() where id = ${id}`), CHECK);
    for (const status of ["pending", "kept", "declined"]) {
      assert.equal(await codeOf(tx, sql, sql`update trips set fare_confirm_status = ${status}, fare_confirm_expires_at = now() where id = ${id}`), null, status);
    }
  });
});

test("an offer attempt outlives the queue entry it closed", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const driverId = await user(tx, sql, "driver");
    const { id: tripId } = await trip(tx, sql);
    const { rows: [terminal] } = await tx.execute(sql`
      insert into trike_terminals (name, position) values (${`T-${randomUUID()}`}, st_setsrid(st_makepoint(121.4, 18.2), 4326)) returning id`);
    const { rows: [entry] } = await tx.execute(sql`
      insert into trike_terminal_queue (terminal_id, driver_id, service_class, left_at, leave_reason)
      values (${terminal.id}, ${driverId}, 'ctrike', now(), 'left') returning id`);
    const { rows: [attempt] } = await tx.execute(sql`
      insert into trip_offer_attempts (trip_id, driver_id, mode, pickup_leg_km, pickup_leg_source, fare_amount, closed_queue_entry_id)
      values (${tripId}, ${driverId}, 'terminal', 1.4, 'osrm', 67, ${entry.id}) returning id`);
    assert.equal(await codeOf(tx, sql, sql`delete from trike_terminal_queue where id = ${entry.id}`), null);
    const { rows: [after] } = await tx.execute(sql`select closed_queue_entry_id, fare_amount from trip_offer_attempts where id = ${attempt.id}`);
    assert.deepEqual(after, { closed_queue_entry_id: null, fare_amount: 67 });
  });
});

test("a chat photo has both sides or none, up to 2048", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const driverId = await user(tx, sql, "driver");
    const row = await message(tx, sql, await trip(tx, sql, driverId), driverId);
    assert.equal(row.photo_width, null);
    const size = (w: number | null, h: number | null) => sql`update trip_messages set photo_width = ${w}, photo_height = ${h} where id = ${row.id}`;
    assert.equal(await codeOf(tx, sql, size(100, null)), CHECK);
    assert.equal(await codeOf(tx, sql, size(null, 100)), CHECK);
    assert.equal(await codeOf(tx, sql, size(0, 100)), CHECK);
    assert.equal(await codeOf(tx, sql, size(100, 2049)), CHECK);
    assert.equal(await codeOf(tx, sql, size(1, 2048)), null);
  });
});

test("photo bytes keep their value, are JPEG and at most 600 KB, and die with the message", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const { tripMessagePhotosTable } = await import("@workspace/db");
    const { eq } = await import("drizzle-orm");
    const driverId = await user(tx, sql, "driver");
    const row = await message(tx, sql, await trip(tx, sql, driverId), driverId);
    const id = Number(row.id);
    const raw = (mime: string, length: number) => sql`insert into trip_message_photos (message_id, mime_type, bytes) values (${id}, ${mime}, decode(repeat('00', ${length}::int), 'hex'))`;
    assert.equal(await codeOf(tx, sql, raw("image/png", 10)), CHECK);
    assert.equal(await codeOf(tx, sql, raw("image/jpeg", 0)), CHECK);
    assert.equal(await codeOf(tx, sql, raw("image/jpeg", 614_401)), CHECK);
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x5c, 0x27, 0xff, 0xd9]);
    await tx.insert(tripMessagePhotosTable).values({ messageId: id, mimeType: "image/jpeg", bytes });
    const [stored] = await tx.select().from(tripMessagePhotosTable).where(eq(tripMessagePhotosTable.messageId, id));
    assert.ok(Buffer.isBuffer(stored.bytes) && stored.bytes.equals(bytes));
    await tx.execute(sql`delete from trip_messages where id = ${id}`);
    assert.deepEqual(await tx.select().from(tripMessagePhotosTable).where(eq(tripMessagePhotosTable.messageId, id)), []);
  });
});

test("an old-style e-jeep service and booking still insert, with stop kinds and no line", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const { service, runId } = await loopRun(tx, sql);
    assert.equal(service.outbound_line, null);
    assert.equal(service.return_line, null);
    const row = await reservation(tx, sql, runId);
    assert.equal(row.pickup_kind, "stop");
    assert.equal(row.dropoff_kind, "stop");
    for (const column of ["pickup_lat", "pickup_lon", "dropoff_lat", "dropoff_lon", "pickup_measure_m", "boarded_at", "boarded_stop_index", "no_show_source"]) {
      assert.equal(row[column], null, column);
    }
  });
});

test("a booking has a point exactly when that end is a spot", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const { runId } = await loopRun(tx, sql);
    const { id } = await reservation(tx, sql, runId);
    const pickup = (kind: string, lat: number | null, lon: number | null) => sql`update fixed_loop_reservations set pickup_kind = ${kind}, pickup_lat = ${lat}, pickup_lon = ${lon} where id = ${id}`;
    const dropoff = (kind: string, lat: number | null, lon: number | null) => sql`update fixed_loop_reservations set dropoff_kind = ${kind}, dropoff_lat = ${lat}, dropoff_lon = ${lon} where id = ${id}`;
    for (const [end, name] of [[pickup, "pickup"], [dropoff, "dropoff"]] as const) {
      assert.equal(await codeOf(tx, sql, end("spot", null, null)), CHECK, `${name}: spot without a point`);
      assert.equal(await codeOf(tx, sql, end("spot", 18.2, null)), CHECK, `${name}: half a point`);
      assert.equal(await codeOf(tx, sql, end("stop", 18.2, 121.4)), CHECK, `${name}: stop with a point`);
      assert.equal(await codeOf(tx, sql, end("stop", null, 121.4)), CHECK, `${name}: stop with half a point`);
      assert.equal(await codeOf(tx, sql, end("spot", 18.2, 121.4)), null, `${name}: spot with a point`);
    }
    assert.equal(await codeOf(tx, sql, pickup("tell_driver", null, null)), CHECK, "a pickup is never tell_driver");
    assert.equal(await codeOf(tx, sql, dropoff("tell_driver", 18.2, 121.4)), CHECK);
    assert.equal(await codeOf(tx, sql, dropoff("tell_driver", null, null)), null);
    const source = (value: string) => sql`update fixed_loop_reservations set no_show_source = ${value} where id = ${id}`;
    assert.equal(await codeOf(tx, sql, source("passenger")), CHECK);
    assert.equal(await codeOf(tx, sql, source("driver")), null);
    assert.equal(await codeOf(tx, sql, source("run_end")), null);
  });
});

test("the same tap id counts once per run", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const { driverId, runId, otherRunId } = await loopRun(tx, sql);
    const tap = (run: number, id: string, kind = "on") => sql`insert into fixed_loop_taps (run_id, tap_id, kind, actor_id, stop_index) values (${run}, ${id}, ${kind}, ${driverId}, 0)`;
    assert.equal(await codeOf(tx, sql, tap(runId, "tap-0000001")), null);
    assert.equal(await codeOf(tx, sql, tap(runId, "tap-0000001")), UNIQUE);
    assert.equal(await codeOf(tx, sql, tap(runId, "tap-0000001", "off")), UNIQUE);
    assert.equal(await codeOf(tx, sql, tap(otherRunId, "tap-0000001")), null);
    assert.equal(await codeOf(tx, sql, tap(runId, "tap-0000002", "undo")), CHECK);
  });
});

test("a deleted account cannot tap", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const { runId } = await loopRun(tx, sql);
    const gone = await user(tx, sql, "driver");
    await markDeleted(tx, sql, gone);
    assert.equal(
      await codeOf(tx, sql, sql`insert into fixed_loop_taps (run_id, tap_id, kind, actor_id, stop_index) values (${runId}, 'tap-0000001', 'on', ${gone}, 0)`),
      CHECK,
    );
  });
});

test("an e-trike wait spot needs both halves; an old-style wait has none", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const { routeId } = await loopRun(tx, sql);
    const passengerId = await user(tx, sql);
    const { rows: [stop] } = await tx.execute(sql`insert into loop_stops (route_id, name, sequence, lat, lon) values (${routeId}, 'S', 1, 18.0, 121.0) returning id`);
    const { rows: [wait] } = await tx.execute(sql`
      insert into etrike_waits (route_id, stop_id, passenger_id, client_request_id, status, expires_at)
      values (${routeId}, ${stop.id}, ${passengerId}, 'a', 'waiting', now() + interval '20 minutes') returning *`);
    assert.deepEqual([wait.spot_lat, wait.spot_lon, wait.spot_measure_m], [null, null, null]);
    const spot = (lat: number | null, lon: number | null) => sql`update etrike_waits set spot_lat = ${lat}, spot_lon = ${lon} where id = ${wait.id}`;
    assert.equal(await codeOf(tx, sql, spot(18.1, null)), CHECK);
    assert.equal(await codeOf(tx, sql, spot(null, 121.1)), CHECK);
    assert.equal(await codeOf(tx, sql, spot(18.1, 121.1)), null);
  });
});
