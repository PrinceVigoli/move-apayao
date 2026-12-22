import { and, asc, desc, eq, gt, gte, inArray, lt, lte, sql, type SQL } from "drizzle-orm";
import {
  db,
  ETRIKE_SERVICE,
  etrikeWaitsTable as waits,
  loopRoutesTable,
  loopStopsTable,
  tripsTable,
  type EtrikeWait,
  type EtrikeWaitEndReason,
} from "@workspace/db";
import type { Transaction } from "./driver-lock";
import { ETRIKE_RECENT_END_MS, ETRIKE_WAIT_TTL_MS, type EtrikeWaitStats, type EtrikeWaitStatus, type EtrikeWaitView } from "./etrike";
import { manilaDayRange } from "./manila-time";
import { isUniqueViolation } from "./pg-errors";
import { PASSENGER_ACTIVE } from "./trip-status";

/**
 * E-trike "I'm waiting" signals (spec §5.5, contract §2-§3). A wait is live
 * while `status = 'waiting' and expires_at > now()`: a wait past its 20
 * minutes that the sweeper has not expired yet never blocks a new wait and
 * never counts as waiting. Rows are kept for reports.
 */

/** A refusal with its HTTP status, optional contract code and extra body fields (shared by the e-trike modules). */
export class EtrikeError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string, readonly extra?: Record<string, unknown>) {
    super(message);
    this.name = "EtrikeError";
  }
}

type Reader = typeof db | Transaction;

/** The contract `EtrikeWait` of a row. */
export function toEtrikeWait(row: EtrikeWait): EtrikeWaitView {
  return {
    id: row.id,
    routeId: row.routeId,
    stopId: row.stopId,
    status: row.status as EtrikeWaitStatus,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    endedReason: row.endedReason,
  };
}

const isLive = () => and(eq(waits.status, "waiting"), gt(waits.expiresAt, sql`now()`));

async function expire(reader: Reader, passengerId?: string): Promise<number> {
  const expired = await reader
    .update(waits)
    .set({ status: "expired", endedReason: "expired", endedAt: sql`${waits.expiresAt}` })
    .where(and(
      eq(waits.status, "waiting"),
      lte(waits.expiresAt, sql`now()`),
      passengerId === undefined ? undefined : eq(waits.passengerId, passengerId),
    ))
    .returning({ id: waits.id });
  return expired.length;
}

/** Expires waiting rows past their expiry, ending them at `expires_at`. Returns how many it expired. */
export function expireEtrikeWaits(filter: { passengerId?: string } = {}): Promise<number> {
  return expire(db, filter.passengerId);
}

async function byRequest(reader: Reader, passengerId: string, clientRequestId: string): Promise<EtrikeWait | undefined> {
  const [row] = await reader
    .select()
    .from(waits)
    .where(and(eq(waits.passengerId, passengerId), eq(waits.clientRequestId, clientRequestId)));
  return row;
}

async function liveWait(reader: Reader, passengerId: string): Promise<EtrikeWait | undefined> {
  const [row] = await reader.select().from(waits).where(and(eq(waits.passengerId, passengerId), isLive()));
  return row;
}

const alreadyWaiting = (wait: EtrikeWait) =>
  new EtrikeError(409, "You are already waiting for an e-trike.", "ALREADY_WAITING", { wait: toEtrikeWait(wait) });

/** The passenger's live wait answers a create: its own request replays it, any other is refused. */
function replayOrRefuse(live: EtrikeWait, clientRequestId: string): { created: false; wait: EtrikeWaitView } {
  if (live.clientRequestId === clientRequestId) return { created: false, wait: toEtrikeWait(live) };
  throw alreadyWaiting(live);
}

/**
 * Starts a wait at a stop of an active e-trike route. The same
 * `clientRequestId` replays its wait (`created: false`) whatever its status.
 * Refused during an active c-trike trip (409 ACTIVE_TRIP) or while another
 * wait is live (409 ALREADY_WAITING with that wait). A race on the one-wait
 * index is re-read outside the transaction and answered the same way.
 */
export async function createEtrikeWait(
  passengerId: string,
  input: { routeId: number; stopId: number; clientRequestId: string },
): Promise<{ created: boolean; wait: EtrikeWaitView }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (trx) => {
        await expire(trx, passengerId);
        const same = await byRequest(trx, passengerId, input.clientRequestId);
        if (same) return { created: false, wait: toEtrikeWait(same) };

        const [trip] = await trx
          .select({ id: tripsTable.id })
          .from(tripsTable)
          .where(and(eq(tripsTable.passengerId, passengerId), inArray(tripsTable.status, [...PASSENGER_ACTIVE])))
          .limit(1);
        if (trip) {
          throw new EtrikeError(409, "Finish or cancel your c-trike ride before waiting for an e-trike.", "ACTIVE_TRIP");
        }
        // Each statement reads its own snapshot (READ COMMITTED): the same request may have
        // committed after the clientRequestId check above, and is then replayed, not refused.
        const live = await liveWait(trx, passengerId);
        if (live) return replayOrRefuse(live, input.clientRequestId);

        const [route] = await trx
          .select({ id: loopRoutesTable.id })
          .from(loopRoutesTable)
          .where(and(
            eq(loopRoutesTable.id, input.routeId),
            eq(loopRoutesTable.service, ETRIKE_SERVICE),
            eq(loopRoutesTable.isActive, true),
          ))
          .for("share");
        if (!route) throw new EtrikeError(404, "Route not found");
        const [stop] = await trx
          .select({ id: loopStopsTable.id })
          .from(loopStopsTable)
          .where(and(
            eq(loopStopsTable.id, input.stopId),
            eq(loopStopsTable.routeId, input.routeId),
            eq(loopStopsTable.isActive, true),
          ))
          .for("share");
        if (!stop) throw new EtrikeError(404, "Stop not found", "STOP_NOT_FOUND");

        const [row] = await trx
          .insert(waits)
          .values({
            routeId: input.routeId,
            stopId: input.stopId,
            passengerId,
            clientRequestId: input.clientRequestId,
            status: "waiting",
            expiresAt: sql`now() + make_interval(secs => ${ETRIKE_WAIT_TTL_MS / 1000})`,
          })
          .returning();
        return { created: true, wait: toEtrikeWait(row!) };
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Another request committed first: the same request replays it, any other is a second wait.
      const same = await byRequest(db, passengerId, input.clientRequestId);
      if (same) return { created: false, wait: toEtrikeWait(same) };
      const live = await liveWait(db, passengerId);
      if (live) return replayOrRefuse(live, input.clientRequestId);
      // The winner ended in between: try once more from the start.
      if (attempt > 0) throw err;
    }
  }
}

/** The passenger cancels their wait. Not theirs → 404; already ended (expired first if stale) → returned unchanged. */
export async function cancelEtrikeWait(passengerId: string, waitId: number): Promise<EtrikeWaitView> {
  await expire(db, passengerId);
  const owned = and(eq(waits.id, waitId), eq(waits.passengerId, passengerId));
  const [cancelled] = await db
    .update(waits)
    .set({ status: "cancelled", endedReason: "passenger_cancelled", endedAt: sql`now()` })
    .where(and(owned, isLive()))
    .returning();
  if (cancelled) return toEtrikeWait(cancelled);
  const [row] = await db.select().from(waits).where(owned);
  if (!row) throw new EtrikeError(404, "Wait not found");
  return toEtrikeWait(row);
}

/** The passenger's live wait, else their newest wait ended in the last 2 minutes, else null. */
export async function currentEtrikeWait(passengerId: string): Promise<EtrikeWaitView | null> {
  await expire(db, passengerId);
  const live = await liveWait(db, passengerId);
  if (live) return toEtrikeWait(live);
  const [recent] = await db
    .select()
    .from(waits)
    .where(and(
      eq(waits.passengerId, passengerId),
      gte(waits.endedAt, sql`now() - make_interval(secs => ${ETRIKE_RECENT_END_MS / 1000})`),
    ))
    .orderBy(desc(waits.endedAt), desc(waits.id))
    .limit(1);
  return recent ? toEtrikeWait(recent) : null;
}

/** A driver reached the stop: every live wait there is served by them. Returns how many. */
export async function serveWaitsAtStop(stopId: number, driverId: string): Promise<number> {
  const served = await db
    .update(waits)
    .set({ status: "served", endedReason: "served", endedAt: sql`now()`, servedByDriverId: driverId })
    .where(and(eq(waits.stopId, stopId), isLive()))
    .returning({ id: waits.id });
  return served.length;
}

/**
 * Cancels the live waits at some stops, on a route or of a passenger, in `trx`, with the given reason. Returns how many.
 * `passenger_cancelled` here is the passenger booking a c-trike (POST /trips), which ends their wait.
 */
export async function endWaits(
  trx: Transaction,
  where: { stopIds: number[] } | { routeId: number } | { passengerId: string },
  reason: Extract<EtrikeWaitEndReason, "stop_retired" | "route_inactive" | "account_deleted" | "passenger_cancelled">,
): Promise<number> {
  let scope: SQL;
  if ("stopIds" in where) {
    if (where.stopIds.length === 0) return 0;
    scope = inArray(waits.stopId, where.stopIds);
  } else if ("routeId" in where) {
    scope = eq(waits.routeId, where.routeId);
  } else {
    scope = eq(waits.passengerId, where.passengerId);
  }
  const ended = await trx
    .update(waits)
    .set({ status: "cancelled", endedReason: reason, endedAt: sql`now()` })
    .where(and(scope, isLive()))
    .returning({ id: waits.id });
  return ended.length;
}

/** Live waits per stop on the given routes (stops without any are absent). */
export async function waitingCountsByStop(routeIds: number[]): Promise<Map<number, number>> {
  if (routeIds.length === 0) return new Map();
  const rows = await db
    .select({ stopId: waits.stopId, count: sql<number>`count(*)::int` })
    .from(waits)
    .where(and(inArray(waits.routeId, routeIds), isLive()))
    .groupBy(waits.stopId);
  return new Map(rows.map((r) => [r.stopId, r.count]));
}

/**
 * Waits per stop for the Manila day `date`: the route's active stops in
 * order, then retired stops that had waits that day. `waitingNow` counts live
 * waits now; the other counts are the waits created that day, by status.
 */
export async function etrikeWaitStats(routeId: number, date: string): Promise<EtrikeWaitStats> {
  const { start, endExclusive } = manilaDayRange(date);
  const thatDay = and(gte(waits.createdAt, start), lt(waits.createdAt, endExclusive));
  const count = (condition: SQL | undefined) => sql<number>`(count(${waits.id}) filter (where ${condition}))::int`;
  const rows = await db
    .select({
      stopId: loopStopsTable.id,
      name: loopStopsTable.name,
      isActive: loopStopsTable.isActive,
      waitingNow: count(isLive()),
      waits: count(thatDay),
      served: count(and(thatDay, eq(waits.status, "served"))),
      expired: count(and(thatDay, eq(waits.status, "expired"))),
      cancelled: count(and(thatDay, eq(waits.status, "cancelled"))),
    })
    .from(loopStopsTable)
    .leftJoin(waits, eq(waits.stopId, loopStopsTable.id))
    .where(eq(loopStopsTable.routeId, routeId))
    .groupBy(loopStopsTable.id)
    .orderBy(desc(loopStopsTable.isActive), asc(loopStopsTable.sequence), asc(loopStopsTable.id));
  return {
    routeId,
    date,
    stops: rows
      .filter((r) => r.isActive || r.waits > 0)
      .map(({ isActive: _isActive, ...stop }) => stop),
  };
}
