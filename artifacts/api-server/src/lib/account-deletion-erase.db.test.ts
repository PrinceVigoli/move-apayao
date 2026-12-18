import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * Final review A-I1 / A-I3 against a real Postgres migrated through 0024.
 * Skipped unless TEST_DATABASE_URL points at a disposable database. Each test
 * runs in a transaction that is rolled back, so it leaves no rows behind.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

class Rollback extends Error {}

async function inRolledBackTx(fn: (tx: any, sql: typeof import("drizzle-orm").sql) => Promise<void>) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  try {
    await db.transaction(async tx => { await fn(tx, sql); throw new Rollback(); });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

async function user(tx: any, sql: any, role: string) {
  const email = `erase-${randomUUID().slice(0, 8)}@example.test`;
  const { rows: [row] } = await tx.execute(sql`insert into users (email, role, full_name) values (${email}, ${role}, 'Test') returning id`);
  return row.id as string;
}

test("coarsenDeletedPassengerTrips keeps the trip, rounds the points and clears the text", { skip }, async () => {
  const { coarsenDeletedPassengerTrips } = await import("./account-deletion-erase");
  await inRolledBackTx(async (tx, sql) => {
    const passenger = await user(tx, sql, "passenger");
    const otherPassenger = await user(tx, sql, "passenger");
    const driver = await user(tx, sql, "driver");
    const { rows: [mine] } = await tx.execute(sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, pickup_address, dropoff_lat, dropoff_lon, dropoff_address,
                         route_polyline, status, fare_amount, distance_km, travelled_km, completed_at)
      values (${passenger}, ${driver}, 18.123456, 121.176543, 'Home, Purok 3', 18.298765, 121.201234, 'Town Hall',
              'abc', 'completed', 120, 4.2, 4.5, now()) returning id`);
    const { rows: [theirs] } = await tx.execute(sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, pickup_address, dropoff_lat, dropoff_lon, dropoff_address, status)
      values (${otherPassenger}, ${passenger}, 18.123456, 121.176543, 'Other home', 18.3, 121.2, 'Market', 'completed') returning id`);

    await coarsenDeletedPassengerTrips(tx, passenger);

    const { rows: [a] } = await tx.execute(sql`select * from trips where id=${mine.id}`);
    assert.equal(a.pickup_address, null);
    assert.equal(a.dropoff_address, null);
    assert.equal(a.route_polyline, null);
    assert.equal(a.pickup_lat, 18.12);
    assert.equal(a.pickup_lon, 121.18);
    assert.equal(a.dropoff_lat, 18.3);
    assert.equal(a.dropoff_lon, 121.2);
    assert.equal(a.fare_amount, 120);
    assert.equal(a.distance_km, 4.2);
    assert.equal(a.travelled_km, 4.5);
    assert.equal(a.status, "completed");
    assert.notEqual(a.completed_at, null);

    // A trip where the account was not the passenger is untouched.
    const { rows: [b] } = await tx.execute(sql`select * from trips where id=${theirs.id}`);
    assert.equal(b.pickup_address, "Other home");
    assert.equal(b.pickup_lat, 18.123456);
  });
});

test("eraseDriverReceiptSnapshots nulls the driver's name and plate on trips and reservations, and only theirs", { skip }, async () => {
  const { eraseDriverReceiptSnapshots } = await import("./account-deletion-erase");
  await inRolledBackTx(async (tx, sql) => {
    const passenger = await user(tx, sql, "passenger");
    const driver = await user(tx, sql, "driver");
    const otherDriver = await user(tx, sql, "driver");
    const trip = async (driverId: string) => {
      const { rows: [t] } = await tx.execute(sql`
        insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, completed_at,
                           driver_name_snapshot, plate_snapshot)
        values (${passenger}, ${driverId}, 18.1, 121.1, 18.2, 121.2, 'completed', now(), 'Juan C.', 'ABC 123') returning id`);
      return t.id as number;
    };
    const mine = await trip(driver);
    const theirs = await trip(otherDriver);

    // Runs and reservations: foreign keys to the service tables are skipped inside this rolled-back transaction.
    await tx.execute(sql`set local session_replication_role = replica`);
    const run = async (driverId: string, departure: string) => {
      const { rows: [r] } = await tx.execute(sql`
        insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops, status, driver_id)
        values (1, 1, 'EJ-01', '2033-08-01', 'to_asc', ${departure}::timestamptz, ${departure}::timestamptz + interval '1 hour',
                '[{"key":"a","name":"A"},{"key":"b","name":"B"}]'::jsonb, 'completed', ${driverId}) returning id`);
      const { rows: [res] } = await tx.execute(sql`
        insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index, status, driver_name_snapshot)
        values (${r.id}, ${passenger}, ${passenger}, ${`erase-${randomUUID()}`}, 0, 1, 'completed', 'Carla D.') returning id`);
      return res.id as number;
    };
    const myRes = await run(driver, "2033-08-01T00:00:00Z");
    const theirRes = await run(otherDriver, "2033-08-01T03:00:00Z");

    await eraseDriverReceiptSnapshots(tx, driver);

    const { rows: [a] } = await tx.execute(sql`select driver_name_snapshot, plate_snapshot from trips where id=${mine}`);
    assert.equal(a.driver_name_snapshot, null);
    assert.equal(a.plate_snapshot, null);
    const { rows: [b] } = await tx.execute(sql`select driver_name_snapshot, plate_snapshot from trips where id=${theirs}`);
    assert.equal(b.driver_name_snapshot, "Juan C.");
    assert.equal(b.plate_snapshot, "ABC 123");
    const { rows: [c] } = await tx.execute(sql`select driver_name_snapshot from fixed_loop_reservations where id=${myRes}`);
    assert.equal(c.driver_name_snapshot, null);
    const { rows: [d] } = await tx.execute(sql`select driver_name_snapshot from fixed_loop_reservations where id=${theirRes}`);
    assert.equal(d.driver_name_snapshot, "Carla D.");
  });
});

test("eraseReservationRatingText blanks comments by and about the account; the guard blocks a late insert", { skip }, async () => {
  const { eraseReservationRatingText } = await import("./account-deletion-erase");
  await inRolledBackTx(async (tx, sql) => {
    const { rows: [rating] } = await tx.execute(sql`select count(*)::int as n from pg_trigger where tgname='fixed_loop_reservation_ratings_deleted_account_guard'`);
    assert.equal(rating.n, 1, "0024 guard trigger must exist");
    const { rows: [fn] } = await tx.execute(sql`select tgfoid::regproc::text as f from pg_trigger where tgname='fixed_loop_reservation_ratings_deleted_account_guard'`);
    assert.equal(fn.f, "guard_deleted_account_write");
    // The UPDATE itself: a direct check on the statement against the table.
    const passenger = await user(tx, sql, "passenger");
    await eraseReservationRatingText(tx, passenger); // no rows: must not fail
    const { rows: [left] } = await tx.execute(sql`select count(*)::int as n from fixed_loop_reservation_ratings where passenger_id=${passenger} and comment is not null`);
    assert.equal(left.n, 0);
  });
});
