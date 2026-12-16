import { and, eq, lt, gte, or, isNull } from "drizzle-orm";
import { db, tripsTable } from "@workspace/db";
import { publishTripUpdate } from "./redis";
import { logger } from "./logger";
import { runExclusive } from "./sweeper-lock";
import { OFFER_TTL_MS, dispatchTrip, rematchTrip } from "./dispatch";

/**
 * Background sweep that rescues trips stuck in `requested` or in an
 * unanswered offer. Every SWEEP_INTERVAL_MS we:
 *
 *   0. Release ride offers whose TTL ran out (20 s terminal, 30 s ordinary)
 *      through `rematchTrip`, the same path as a decline (A2): the next
 *      queued driver in terminal mode, else the nearest driver, never anyone
 *      already offered this trip (A3).
 *   1. Re-attempt dispatch for every `requested` trip younger than
 *      REQUEST_TTL_MS — a driver may have come online, joined the queue,
 *      finished a ride, or moved into range since the last attempt.
 *   2. Expire `requested` trips older than REQUEST_TTL_MS to `cancelled`
 *      (cancelReason: "no_driver_available") so the passenger gets a clear
 *      terminal answer instead of an indefinite wait, and can re-book.
 *
 * Every transition publishes a trip update on Redis pub/sub, which the
 * passenger's SSE tracking stream and query refreshes pick up.
 *
 * Every write is conditional and every assignment goes through the dispatch
 * match commit (driver lock + trips_active_driver_unique_idx), so a second
 * sweeping instance or a racing accept can never double-assign.
 */
const SWEEP_INTERVAL_MS = 5_000;
const REQUEST_TTL_MS = 5 * 60 * 1000; // give up after 5 minutes of searching

let timer: NodeJS.Timeout | null = null;
let running = false;

async function sweepOnce(): Promise<void> {
  if (running) return; // never overlap sweeps in this process
  running = true;
  try {
    // ...nor across API instances: only one instance sweeps per pass.
    await runExclusive("trip-sweeper", sweepPass);
  } catch (err) {
    logger.error({ err }, "Trip sweeper could not take its lock");
  } finally {
    running = false;
  }
}

async function sweepPass(): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - REQUEST_TTL_MS);
    const now = new Date();

    // --- 0. Reassign ride offers a driver did not answer -------------------
    const expiredOffers = await db
      .select({ id: tripsTable.id, driverId: tripsTable.driverId })
      .from(tripsTable)
      .where(
        and(
          eq(tripsTable.status, "matched"),
          or(
            lt(tripsTable.offerExpiresAt, now),
            and(
              isNull(tripsTable.offerExpiresAt),
              lt(tripsTable.matchedAt, new Date(Date.now() - OFFER_TTL_MS)),
            ),
          ),
        ),
      )
      .limit(50);

    for (const trip of expiredOffers) {
      const previousDriverId = trip.driverId;
      if (!previousDriverId) continue;
      try {
        // Released under the driver's lock; if acceptance won the race the
        // conditional release returns nothing and the driver stays busy.
        const rematch = await db.transaction((trx) =>
          rematchTrip(trx, trip.id, previousDriverId, "expired"),
        );
        if (rematch) await rematch.after();
      } catch (err) {
        logger.warn({ err, tripId: trip.id }, "Expired offer reassignment failed");
      }
    }

    // --- 1. Retry dispatch for fresh requested trips -----------------------
    const pending = await db
      .select({ id: tripsTable.id })
      .from(tripsTable)
      .where(and(eq(tripsTable.status, "requested"), gte(tripsTable.createdAt, cutoff)))
      .limit(50);

    for (const trip of pending) {
      const matched = await dispatchTrip(trip.id);
      if (matched) {
        logger.info({ tripId: trip.id, driverId: matched.driverId }, "Sweeper matched stuck trip");
      }
    }

    // --- 2. Expire requested trips past the TTL ----------------------------
    const expired = await db
      .update(tripsTable)
      .set({
        status: "cancelled",
        cancelReason: "no_driver_available",
        cancelReasonCode: "no_driver_available",
        cancelledAt: new Date(),
      })
      .where(and(eq(tripsTable.status, "requested"), lt(tripsTable.createdAt, cutoff)))
      .returning({ id: tripsTable.id });

    for (const t of expired) {
      logger.info({ tripId: t.id }, "Sweeper expired unmatched trip");
      await publishTripUpdate(t.id, { event: "expired", reason: "no_driver_available" }).catch(() => {});
    }
  } catch (err) {
    logger.error({ err }, "Trip sweeper pass failed");
  }
}

export function startTripSweeper(): void {
  if (timer) return;
  timer = setInterval(() => void sweepOnce(), SWEEP_INTERVAL_MS);
  logger.info(
    { intervalMs: SWEEP_INTERVAL_MS, ttlMs: REQUEST_TTL_MS },
    "Trip sweeper started",
  );
}

export function stopTripSweeper(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
