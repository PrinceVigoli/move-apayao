import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

/**
 * Cross-instance mutual exclusion for background sweepers and timers.
 *
 * Every API instance runs the same timers. `runExclusive` lets only one of
 * them do a given pass: it opens a transaction and takes a TRANSACTION-level
 * advisory lock (`pg_try_advisory_xact_lock`). If another instance holds it,
 * this pass is skipped, not queued. The lock is released when the transaction
 * ends, so it can never leak to another request on a pooled connection
 * (which a session-level advisory lock could). Redis locks are not used: the
 * no-op Redis proxy (lib/redis.ts) would make them fail silently.
 *
 * The transaction only holds the lock; `fn` does its work with `db` as usual,
 * so its writes commit independently. Every sweep must still be idempotent on
 * its own: the lock prevents duplicate work, it does not make work safe.
 */

const LOCK_NAME = /^[a-z0-9][a-z0-9._:-]{0,47}$/;

/** The advisory-lock key text for a sweeper name. Postgres hashes it with hashtext(). */
export function lockKey(name: string): string {
  if (!LOCK_NAME.test(name)) throw new Error(`Invalid sweeper lock name: ${JSON.stringify(name)}`);
  return `move-apayao:sweeper:${name}`;
}

export type ExclusiveResult<T> = { ran: true; value: T } | { ran: false };

/** Runs `fn` unless another process is already running the sweeper called `name`. */
export async function runExclusive<T>(name: string, fn: () => Promise<T>): Promise<ExclusiveResult<T>> {
  const key = lockKey(name);
  return db.transaction(async (trx) => {
    const result = await trx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext(${key})) as locked`,
    );
    if (result.rows[0]?.locked !== true) return { ran: false as const };
    return { ran: true as const, value: await fn() };
  });
}
