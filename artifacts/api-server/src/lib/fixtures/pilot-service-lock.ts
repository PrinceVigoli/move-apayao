/**
 * Test support only (DB tests): serialises the tests that create the real
 * e-jeep pilot service (`fixed_loop_services.key = FIXED_LOOP_KEY`, a unique
 * key) and remove it again: the stops-editor HTTP test in
 * fixed-loop-stops.db.test.ts and the `/fixed-loop/*` byte-identity test in
 * etrike-integration.db.test.ts. `tsx --test` runs files in parallel; without
 * this lock one of them saw the other's service and skipped, or both checked
 * at once and one insert failed on the unique key.
 *
 * `fn` runs while a transaction holds an advisory lock; it does its work
 * with `db` as usual (its writes commit on their own). Import this only after
 * DATABASE_URL points at the test database.
 */
export async function withPilotServiceLock<T>(fn: () => Promise<T>): Promise<T> {
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  return db.transaction(async (tx) => {
    // Waiting for the other file's test can take longer than the pool's
    // statement_timeout; the wait is bounded here instead.
    await tx.execute(sql`set local statement_timeout = '120s'`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('move-apayao:test:pilot-service'))`);
    return fn();
  });
}
