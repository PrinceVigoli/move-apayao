import { sql } from "drizzle-orm";
import type { db } from "@workspace/db";

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Per-driver serialisation (cross-cutting rule 4). Takes a transaction-level
 * advisory lock keyed on the driver, held until the transaction ends. Queue
 * join and leave, accept, and shift start and end take it, so two of them
 * for one driver never interleave. Re-entrant within one transaction.
 *
 * The single-key form keeps these locks apart from the sweeper locks, which
 * use the two-key form (lib/sweeper-lock.ts).
 */
export async function withDriverLock(trx: Transaction, driverId: string): Promise<void> {
  await trx.execute(sql`select pg_advisory_xact_lock(hashtext(${`driver:${driverId}`}))`);
}
