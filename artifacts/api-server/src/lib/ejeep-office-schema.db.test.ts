import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { FIXED_LOOP_CANCEL_REASONS, FIXED_LOOP_CANCELLERS } from "@workspace/db/schema";

/**
 * Migration 0037 (the office cancels e-jeep trips) against a real Postgres.
 * Skipped unless TEST_DATABASE_URL points at a disposable database. Each case
 * runs in a transaction that is rolled back.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

/** Postgres: a check refused the value. */
const CHECK = "23514";

class Rollback extends Error {}

type Ids = { vehicle: number; run: number; reservation: number };

/** One trip and one booking, inserted with only the columns that the server before 0037 knows. */
async function withOldRows(check: (tx: any, sql: typeof import("drizzle-orm").sql, ids: Ids) => Promise<void>) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  try {
    await db.transaction(async (tx) => {
      const one = async (query: ReturnType<typeof sql>) => ((await tx.execute(query)).rows[0] as { id: any }).id;
      const person = (role: string) =>
        one(sql`insert into users (email, role, full_name) values (${`ejeep-office-${randomUUID()}@example.test`}, ${role}, 'Test') returning id`);
      const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }]);
      const passenger = await person("passenger");
      const route = await one(sql`insert into loop_routes (name) values (${`Test ${randomUUID()}`}) returning id`);
      const vehicle = await one(sql`insert into loop_vehicles (route_id, driver_id) values (${route}, ${await person("driver")}) returning id`);
      const service = await one(sql`
        insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
        values (${randomUUID()}, 'Test', ${vehicle}, 'Unit 01', ${stops}::jsonb, ${stops}::jsonb) returning id`);
      const run = await one(sql`
        insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops)
        values (${service}, ${vehicle}, 'Unit 01', '2027-01-04', 'to_asc', '2027-01-04T06:30:00+08', '2027-01-04T07:00:00+08', ${stops}::jsonb) returning id`);
      const reservation = await one(sql`
        insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index)
        values (${run}, ${passenger}, ${passenger}, ${randomUUID()}, 0, 1) returning id`);
      await check(tx, sql, { vehicle, run, reservation });
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

test("what the server before 0037 inserts still works, and the new columns are empty", { skip }, async () => {
  await withOldRows(async (tx, sql, { vehicle, run, reservation }) => {
    const { rows } = await tx.execute(sql`
      select r.cancel_reason_code, r.cancelled_by, r.restored_at, b.run_cancelled_at, v.driver_since
        from fixed_loop_runs r join fixed_loop_reservations b on b.run_id = r.id join loop_vehicles v on v.id = r.vehicle_id
       where r.id = ${run} and b.id = ${reservation} and v.id = ${vehicle}`);
    assert.deepEqual(rows, [{ cancel_reason_code: null, cancelled_by: null, restored_at: null, run_cancelled_at: null, driver_since: null }]);
  });
});

test("a trip takes only the known reasons, and only a driver, the office or the switch can cancel it", { skip }, async () => {
  await withOldRows(async (tx, sql, { run }) => {
    /** The error that Postgres gives for this value, or null. */
    const refused = async (column: "cancel_reason_code" | "cancelled_by", value: string): Promise<string | null> => {
      await tx.execute(sql`savepoint probe`);
      try {
        await tx.execute(sql`update fixed_loop_runs set ${sql.raw(column)} = ${value} where id = ${run}`);
        await tx.execute(sql`release savepoint probe`);
        return null;
      } catch (error: any) {
        await tx.execute(sql`rollback to savepoint probe`);
        return error?.code ?? error?.cause?.code;
      }
    };
    for (const reason of FIXED_LOOP_CANCEL_REASONS) assert.equal(await refused("cancel_reason_code", reason), null, reason);
    for (const by of FIXED_LOOP_CANCELLERS) assert.equal(await refused("cancelled_by", by), null, by);
    // A passenger's words are not the office's.
    assert.equal(await refused("cancel_reason_code", "changed_mind"), CHECK);
    assert.equal(await refused("cancelled_by", "passenger"), CHECK);
  });
});
