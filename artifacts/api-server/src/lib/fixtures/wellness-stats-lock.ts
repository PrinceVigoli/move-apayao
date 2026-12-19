/**
 * Test support only (DB tests): serialises the tests that share the wellness
 * statistics' global state across test files. `tsx --test` runs files in
 * parallel, and these tests touch rows no test can call its own: the
 * identifier-free `wellness_stats_monthly` and `wellness_stats_days`, the
 * `sweeper_runs` row of the wellness retention job, and that job's
 * runExclusive lock.
 *
 * `fn` runs while a transaction holds an advisory lock; it does its work
 * with `db` as usual (its writes commit on their own). Import this only after
 * DATABASE_URL points at the test database.
 */
export async function withWellnessStatsLock<T>(fn: () => Promise<T>): Promise<T> {
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  return db.transaction(async (tx) => {
    // Waiting for another file's test can take longer than the pool's
    // statement_timeout; the wait is bounded here instead.
    await tx.execute(sql`set local statement_timeout = '120s'`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('move-apayao:test:wellness-stats'))`);
    return fn();
  });
}
