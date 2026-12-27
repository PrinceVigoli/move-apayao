import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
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
import {
  directionOptions, ETRIKE_RECENT_END_MS, ETRIKE_STOP_RADIUS_M, ETRIKE_WAIT_TTL_MS, loopLine, spotLabel, spotsOnLoop, waitEndedText, wentPast,
  type CreateEtrikeWaitInput, type DriverSpotWait, type EtrikeSpot, type EtrikeStopPoint, type EtrikeWaitStats, type EtrikeWaitStatus, type EtrikeWaitView,
} from "./etrike";
// etrike-routes-db imports this file too; both sides use the other only inside functions.
import { loadRouteStops } from "./etrike-routes-db";
import { logger } from "./logger";
import { manilaDayRange } from "./manila-time";
import { isUniqueViolation } from "./pg-errors";
import { sendPushToUser } from "./push";
import { decodeLine, NO_ROAD_LINE, tooFarFromRoute, type LinePoint, type PointRefusal } from "./road-line";
import { haversineMeters } from "./trail-distance";
import { PASSENGER_ACTIVE } from "./trip-status";

/**
 * E-trike "I'm waiting" signals (spec §5.5, contract §2-§3). A wait is live
 * while `status = 'waiting' and expires_at > now()`: a wait past its 20
 * minutes that the sweeper has not expired yet never blocks a new wait and
 * never counts as waiting. Rows are kept for reports.
 *
 * Release 2: a wait can be at a spot, a point on the road between stops. It is
 * stored under the next stop, which the e-trike reaches after the passenger, so
 * expiry, reports and installed driver apps need to know nothing about it.
 */

/** A refusal with its HTTP status, optional contract code and extra body fields (shared by the e-trike modules). */
export class EtrikeError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string, readonly extra?: Record<string, unknown>) {
    super(message);
    this.name = "EtrikeError";
  }
}

type Reader = typeof db | Transaction;

/** The contract `EtrikeWait` of a row. A spot is named after the stops around it as they are now. */
async function toEtrikeWait(reader: Reader, row: EtrikeWait): Promise<EtrikeWaitView> {
  const spot = row.spotLat === null || row.spotLon === null
    ? null
    : { lat: row.spotLat, lon: row.spotLon, label: spotLabel(await loadRouteStops(reader, row.routeId), row.stopId) };
  return {
    id: row.id,
    routeId: row.routeId,
    stopId: row.stopId,
    status: row.status as EtrikeWaitStatus,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    endedReason: row.endedReason,
    spot,
  };
}

const isLive = () => and(eq(waits.status, "waiting"), gt(waits.expiresAt, sql`now()`));

/** What a push needs of a wait that has just ended. */
const JUST_ENDED = { id: waits.id, routeId: waits.routeId, passengerId: waits.passengerId, spotLat: waits.spotLat, expiresAt: waits.expiresAt };
type JustEnded = Pick<EtrikeWait, keyof typeof JUST_ENDED>;

/** Seconds: after that, nobody needs to hear it any more. */
const NEWS_FOR_S = { served: 600, expired: 3600 };

/** One push per ended wait: its UPDATE returned it once. Not awaited, because a driver's position must not wait for it. */
function tellPassengers(ended: JustEnded[], status: "served" | "expired"): void {
  for (const { id, routeId, passengerId, spotLat, expiresAt } of ended) {
    const sinceEndS = (Date.now() - expiresAt.getTime()) / 1000;
    // The server was down for long, and this wait ended hours ago.
    if (sinceEndS > NEWS_FOR_S.expired) continue;
    void sendPushToUser(passengerId, {
      ...waitEndedText(status, spotLat !== null),
      data: { type: "etrike_wait", routeId, waitId: id, status },
      // From the end of the wait, not from this sending; in whole minutes.
      ttl: Math.min(NEWS_FOR_S[status], Math.max(60, Math.ceil((NEWS_FOR_S[status] - sinceEndS) / 60) * 60)),
    }).catch((err) => logger.warn({ err, waitId: id }, "E-trike wait notification failed"));
  }
}

/** Silent: whoever waits again or cancels is looking at the page, and the answer shows the end. */
async function expire(reader: Reader, passengerId?: string): Promise<JustEnded[]> {
  return reader
    .update(waits)
    .set({ status: "expired", endedReason: "expired", endedAt: sql`${waits.expiresAt}` })
    .where(and(
      eq(waits.status, "waiting"),
      lte(waits.expiresAt, sql`now()`),
      passengerId === undefined ? undefined : eq(waits.passengerId, passengerId),
    ))
    .returning(JUST_ENDED);
}

/** Expires waiting rows past their expiry, ending them at `expires_at`, and tells their passengers. Returns how many it expired. */
export async function expireEtrikeWaits(filter: { passengerId?: string } = {}): Promise<number> {
  const expired = await expire(db, filter.passengerId);
  tellPassengers(expired, "expired");
  return expired.length;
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

/** The passenger's live wait answers a create: its own request replays it, any other is refused. */
async function replayOrRefuse(reader: Reader, live: EtrikeWait, clientRequestId: string): Promise<{ created: false; wait: EtrikeWaitView }> {
  const wait = await toEtrikeWait(reader, live);
  if (live.clientRequestId === clientRequestId) return { created: false, wait };
  throw new EtrikeError(409, "You are already waiting for an e-trike.", "ALREADY_WAITING", { wait });
}

/** The spot on the route's road for a point on the map, or the refusal. A road driven both ways needs `nextStopId`. */
function chooseSpot(polyline: string | null, stops: EtrikeStopPoint[], point: LinePoint, nextStopId: number | undefined): EtrikeSpot {
  const refuse = ({ code, message, extra }: PointRefusal) => new EtrikeError(409, message, code, extra);
  const line = loopLine(polyline, stops);
  if (!line) throw refuse(NO_ROAD_LINE);
  const spots = spotsOnLoop(line, stops, point);
  if (spots.length === 0) throw refuse(tooFarFromRoute(decodeLine(line.polyline)!, point));
  const chosen = spots.length === 1 ? spots[0] : spots.find((spot) => spot.nextStopId === nextStopId);
  if (chosen) return chosen;
  const options = directionOptions(stops, spots.map((spot) => spot.nextStopId));
  throw refuse({ code: "DIRECTION_NEEDED", message: "Which way are you going?", extra: { options } });
}

/**
 * Starts a wait at a stop of an active e-trike route, or at a spot on its road.
 * The same `clientRequestId` replays its wait (`created: false`) whatever its status.
 * Refused during an active c-trike trip (409 ACTIVE_TRIP) or while another
 * wait is live (409 ALREADY_WAITING with that wait). A race on the one-wait
 * index is re-read outside the transaction and answered the same way.
 */
export async function createEtrikeWait(
  passengerId: string,
  input: CreateEtrikeWaitInput,
): Promise<{ created: boolean; wait: EtrikeWaitView }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (trx) => {
        await expire(trx, passengerId);
        const same = await byRequest(trx, passengerId, input.clientRequestId);
        if (same) return { created: false, wait: await toEtrikeWait(trx, same) };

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
        if (live) return await replayOrRefuse(trx, live, input.clientRequestId);

        const [route] = await trx
          .select({ polyline: loopRoutesTable.routePolyline })
          .from(loopRoutesTable)
          .where(and(
            eq(loopRoutesTable.id, input.routeId),
            eq(loopRoutesTable.service, ETRIKE_SERVICE),
            eq(loopRoutesTable.isActive, true),
          ))
          .for("share");
        if (!route) throw new EtrikeError(404, "Route not found");
        // Stops change only under the route's row lock, so the list stays as it is until this wait is saved.
        const stops = await loadRouteStops(trx, input.routeId);
        const spot = input.spot && chooseSpot(route.polyline, stops, input.spot, input.spot.nextStopId);
        const stopId = spot ? spot.nextStopId : input.stopId;
        if (!stops.some((stop) => stop.id === stopId)) throw new EtrikeError(404, "Stop not found", "STOP_NOT_FOUND");

        const [row] = await trx
          .insert(waits)
          .values({
            routeId: input.routeId,
            stopId: stopId!,
            spotLat: spot?.lat,
            spotLon: spot?.lon,
            spotMeasureM: spot?.measureM,
            passengerId,
            clientRequestId: input.clientRequestId,
            status: "waiting",
            expiresAt: sql`now() + make_interval(secs => ${ETRIKE_WAIT_TTL_MS / 1000})`,
          })
          .returning();
        return { created: true, wait: await toEtrikeWait(trx, row!) };
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Another request committed first: the same request replays it, any other is a second wait.
      const same = await byRequest(db, passengerId, input.clientRequestId);
      if (same) return { created: false, wait: await toEtrikeWait(db, same) };
      const live = await liveWait(db, passengerId);
      if (live) return await replayOrRefuse(db, live, input.clientRequestId);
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
  if (cancelled) return toEtrikeWait(db, cancelled);
  const [row] = await db.select().from(waits).where(owned);
  if (!row) throw new EtrikeError(404, "Wait not found");
  return toEtrikeWait(db, row);
}

/** The passenger's live wait, else their newest wait ended in the last 2 minutes, else null. */
export async function currentEtrikeWait(passengerId: string): Promise<EtrikeWaitView | null> {
  // Home and My rides ask too, before the timer does, and show only a wait that goes on: this end is told as well.
  await expireEtrikeWaits({ passengerId });
  const live = await liveWait(db, passengerId);
  if (live) return toEtrikeWait(db, live);
  const [recent] = await db
    .select()
    .from(waits)
    .where(and(
      eq(waits.passengerId, passengerId),
      gte(waits.endedAt, sql`now() - make_interval(secs => ${ETRIKE_RECENT_END_MS / 1000})`),
    ))
    .orderBy(desc(waits.endedAt), desc(waits.id))
    .limit(1);
  return recent ? toEtrikeWait(db, recent) : null;
}

async function serve(which: SQL | undefined, driverId: string): Promise<number> {
  const served = await db
    .update(waits)
    .set({ status: "served", endedReason: "served", endedAt: sql`now()`, servedByDriverId: driverId })
    .where(and(which, isLive()))
    .returning(JUST_ENDED);
  tellPassengers(served, "served");
  return served.length;
}

/**
 * A driver reached the stop: every live wait there is served by them. Returns
 * how many. A spot before the stop counts only when its passenger waited before
 * `onTheWaySince`, when the driver was still at an earlier stop: someone who
 * began to wait later may have seen this e-trike drive away. Null: no spot.
 */
export function serveWaitsAtStop(stopId: number, driverId: string, onTheWaySince: Date | null = null): Promise<number> {
  const passed = or(isNull(waits.spotLat), onTheWaySince ? lt(waits.createdAt, onTheWaySince) : undefined);
  return serve(and(eq(waits.stopId, stopId), passed), driverId);
}

/**
 * A driver on the way to one of these stops is here: the live waits at a spot before it within 60 m are served, with
 * `begunBy` only those that had begun by then. Returns how many.
 */
export async function serveSpotsNear(nextStopIds: number[], at: LinePoint, driverId: string, begunBy?: Date): Promise<number> {
  const spots = await db
    .select({ id: waits.id, lat: waits.spotLat, lon: waits.spotLon })
    .from(waits)
    .where(and(inArray(waits.stopId, nextStopIds), isNotNull(waits.spotLat), begunBy && lte(waits.createdAt, begunBy), isLive()));
  const near = spots.filter(({ lat, lon }) => haversineMeters(at, { lat: lat!, lon: lon! }) <= ETRIKE_STOP_RADIUS_M);
  return near.length === 0 ? 0 : serve(inArray(waits.id, near.map(({ id }) => id)), driverId);
}

/**
 * A driver was here, at `start` or on the way from it to `nextStopId`, and that shows only now. The live waits within 60 m are
 * served: at a spot on either side of `start` those that had begun by `then.nearMs`, when the driver was last near this place, and at
 * `start` itself those that had begun by `then.atMs`, when they were last at that stop. Without `nearMs`, `atMs` counts for both.
 * Returns how many.
 */
export async function serveWaitsThen(start: EtrikeStopPoint, nextStopId: number, then: LinePoint & { atMs: number; nearMs?: number },
  driverId: string): Promise<number> {
  const served = await serveSpotsNear([start.id, nextStopId], then, driverId, new Date(then.nearMs ?? then.atMs));
  if (haversineMeters(then, start) > ETRIKE_STOP_RADIUS_M) return served;
  return served + await serve(and(eq(waits.stopId, start.id), isNull(waits.spotLat), lte(waits.createdAt, new Date(then.atMs))), driverId);
}

/**
 * The driver was last seen at `from`, on the way to `nextStopId`, and next at `to` (null: at that stop, or past it): a weak
 * signal in between. The live waits at the spots they passed are served, if these had begun when the driver was still
 * before them. Returns how many.
 */
export async function serveSpotsPassed(nextStopId: number, stops: EtrikeStopPoint[], from: LinePoint & { atMs: number }, to: LinePoint | null,
  driverId: string): Promise<number> {
  const spots = await db
    .select({ id: waits.id, lat: waits.spotLat, lon: waits.spotLon, polyline: loopRoutesTable.routePolyline })
    .from(waits)
    .innerJoin(loopRoutesTable, eq(loopRoutesTable.id, waits.routeId))
    .where(and(eq(waits.stopId, nextStopId), isNotNull(waits.spotLat), lte(waits.createdAt, new Date(from.atMs)), isLive()));
  const line = spots.length > 0 ? loopLine(spots[0]!.polyline, stops) : null;
  if (!line) return 0;
  const passed = spots.filter(({ lat, lon }) => wentPast(line, stops, nextStopId, { lat: lat!, lon: lon! }, from, to));
  return passed.length === 0 ? 0 : serve(inArray(waits.id, passed.map(({ id }) => id)), driverId);
}

/** The live waits at spots on a route, for its drivers: where, never who. */
export async function liveSpotWaits(routeId: number, stops: EtrikeStopPoint[]): Promise<DriverSpotWait[]> {
  const spots = await db
    .select({ id: waits.id, lat: waits.spotLat, lon: waits.spotLon, nextStopId: waits.stopId })
    .from(waits)
    .where(and(eq(waits.routeId, routeId), isNotNull(waits.spotLat), isLive()))
    .orderBy(asc(waits.id));
  return spots.map((spot) => ({ ...spot, lat: spot.lat!, lon: spot.lon!, label: spotLabel(stops, spot.nextStopId) }));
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

/** Everyone who waits for a stop, and how many of them at a spot before it. */
export type WaitingCount = { all: number; atSpots: number };

/** Live waits per stop on the given routes (stops without any are absent). */
export async function waitingCountsByStop(routeIds: number[]): Promise<Map<number, WaitingCount>> {
  if (routeIds.length === 0) return new Map();
  const rows = await db
    .select({ stopId: waits.stopId, all: sql<number>`count(*)::int`, atSpots: sql<number>`count(${waits.spotLat})::int` })
    .from(waits)
    .where(and(inArray(waits.routeId, routeIds), isLive()))
    .groupBy(waits.stopId);
  return new Map(rows.map(({ stopId, ...count }) => [stopId, count]));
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
