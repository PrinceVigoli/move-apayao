import { and, eq, lt, gte, inArray, or, isNull, sql } from "drizzle-orm";
import { db, tripsTable } from "@workspace/db";
import { publishTripUpdate } from "./redis";
import { logger } from "./logger";
import { runExclusive } from "./sweeper-lock";
import { OFFER_TTL_MS, REQUEST_TTL_MS, dispatchTrip, rematchTrip } from "./dispatch";
import { cancelNotice, systemCancelReason } from "./cancel-reasons";
import { sendPushToUser } from "./push";
import { expireEtrikeWaits } from "./etrike-waits-db";

/**
 * Background sweep that rescues trips stuck in `requested` or in an
 * unanswered offer. Every SWEEP_INTERVAL_MS we:
 *
 *   0. Release ride offers whose TTL ran out (30 s terminal, 30 s ordinary)
 *      through `rematchTrip`, the same path as a decline (A2): the next
 *      queued driver in terminal mode, else the nearest driver, never anyone
 *      already offered this trip (A3). A trip past REQUEST_TTL_MS (5 min,
 *      in dispatch.ts) gets no new offer; step 2 cancels it in the same pass.
 *   1. Re-attempt dispatch for every `requested` trip younger than
 *      REQUEST_TTL_MS — a driver may have come online, joined the queue,
 *      finished a ride, or moved into range since the last attempt.
 *   2. Expire `requested` trips older than REQUEST_TTL_MS to `cancelled`
 *      by `system` (Part 23): `offer_timeouts_exhausted` when at least one
 *      offer expired unanswered, else `no_driver_found` (nobody offered, or
 *      every offer declined). The passenger gets
 *      a clear terminal answer instead of an indefinite wait, and can re-book.
 *   3. Expire e-trike waits past their 20 minutes (`expireEtrikeWaits`), in
 *      its own try/catch so a failure there never skips the trip steps.
 *
 * Every transition publishes a trip update on Redis pub/sub, which the
 * passenger's SSE tracking stream and query refreshes pick up.
 *
 * Every write is conditional and every assignment goes through the dispatch
 * match commit (driver lock + trips_active_driver_unique_idx), so a second
 * sweeping instance or a racing accept can never double-assign.
 */
const SWEEP_INTERVAL_MS = 5_000;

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
    await expireUnmatchedTrips();
  } catch (err) {
    logger.error({ err }, "Trip sweeper pass failed");
  }

  // --- 3. Expire e-trike waits past their expiry ---------------------------
  try {
    await expireEtrikeWaits();
  } catch (err) {
    logger.error({ err }, "E-trike wait expiry failed");
  }
}

/**
 * Step 2: cancels `requested` trips older than REQUEST_TTL_MS as `system`.
 * DB time decides the age (rule 8). Each trip is its own conditional
 * update, so a trip matched meanwhile is never cancelled (rule 13).
 * `tripIds` narrows the pass (tests). Returns the expired trip ids.
 */
export async function expireUnmatchedTrips(tripIds?: number[]): Promise<number[]> {
  const tooOld = sql`now() - make_interval(secs => ${REQUEST_TTL_MS / 1000})`;
  const stale = await db
    .select({
      id: tripsTable.id,
      // Offers that ran out unanswered (declines don't count; review m7).
      // Spelled out in SQL on purpose: in a single-table select Drizzle drops
      // the table name from columns inside sql``, so `${tripsTable.id}` would
      // render as a bare "id" and bind to trip_offer_attempts.id.
      expiredOffers: sql<number>`(select count(*)::int from trip_offer_attempts toa where toa.trip_id = "trips"."id" and toa.outcome = 'expired')`,
    })
    .from(tripsTable)
    .where(
      and(
        eq(tripsTable.status, "requested"),
        lt(tripsTable.createdAt, tooOld),
        tripIds ? inArray(tripsTable.id, tripIds) : undefined,
      ),
    )
    .limit(50);

  const expiredIds: number[] = [];
  for (const candidate of stale) {
    const reason = systemCancelReason(candidate.expiredOffers);
    const [expiredTrip] = await db
      .update(tripsTable)
      .set({
        status: "cancelled",
        cancelReason: reason,
        cancelReasonCode: reason,
        cancelledByRole: "system",
        cancelStage: "requested",
        cancelledAt: sql`now()`,
      })
      .where(and(eq(tripsTable.id, candidate.id), eq(tripsTable.status, "requested"), lt(tripsTable.createdAt, tooOld)))
      .returning({ id: tripsTable.id, passengerId: tripsTable.passengerId });
    if (!expiredTrip) continue;
    expiredIds.push(expiredTrip.id);
    logger.info({ tripId: expiredTrip.id, reason }, "Sweeper expired unmatched trip");
    // After the update committed (rule 22).
    await publishTripUpdate(expiredTrip.id, { event: "expired", reason }).catch(() => {});
    const { title, body } = cancelNotice({ actor: "system", reasonCode: reason }, "passenger");
    void sendPushToUser(expiredTrip.passengerId, {
      title,
      body,
      data: { type: "trip_status", tripId: expiredTrip.id, status: "cancelled" },
    });
  }
  return expiredIds;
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
