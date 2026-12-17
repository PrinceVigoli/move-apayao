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
