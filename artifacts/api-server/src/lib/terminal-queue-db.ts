import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  db,
  trikeTerminalQueueTable,
  trikeTerminalsTable,
  type TerminalQueueClass,
  type TerminalQueueLeaveReason,
} from "@workspace/db";
import { getRedis } from "./redis";
import { logger } from "./logger";
import { runExclusive } from "./sweeper-lock";
import { LIVE_POSITION_MAX_AGE_MS, QUEUE_STALE_DROP_MS } from "./freshness";
import type { Transaction } from "./driver-lock";
import {
  QUEUE_OUT_KEY_TTL_S,
  QUEUE_SWEEP_INTERVAL_MS,
  isInsideTerminal,
  placeInQueue,
  queueOutKey,
  shouldDropForRadius,
} from "./terminal-queue";

/**
 * Database side of trike terminal queues (Part 11, race review A4).
 *
 * Every queue state change is a conditional `UPDATE … WHERE left_at IS NULL
 * RETURNING`, so join, leave, accept, shift end and the sweeper can never
 * double-close an entry; the partial unique index on open entries per driver
 * is the final guard against a double open. Side effects (push, Redis
 * cleanup) run only after commit, and only for the rows a statement returned.
 */

/** PostGIS stores x = longitude and y = latitude. */
export const terminalColumns = {
  id: trikeTerminalsTable.id,
  name: trikeTerminalsTable.name,
  lat: sql<number>`ST_Y(${trikeTerminalsTable.position})`.mapWith(Number),
  lon: sql<number>`ST_X(${trikeTerminalsTable.position})`.mapWith(Number),
  radiusM: trikeTerminalsTable.radiusM,
  status: trikeTerminalsTable.status,
  notes: trikeTerminalsTable.notes,
  createdAt: trikeTerminalsTable.createdAt,
  updatedAt: trikeTerminalsTable.updatedAt,
};

export type TerminalRow = {
  id: number;
  name: string;
  lat: number;
  lon: number;
  radiusM: number;
  status: string;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export interface ClosedEntry {
  id: number;
  driverId: string;
  terminalId: number;
}

/** Closes the driver's open entry, if any. Returns it only when this call closed it. */
export async function closeOpenQueueEntry(
  trx: Transaction,
  driverId: string,
  reason: TerminalQueueLeaveReason,
): Promise<ClosedEntry | null> {
  const [closed] = await trx
    .update(trikeTerminalQueueTable)
    .set({ leftAt: sql`now()`, leaveReason: reason })
    .where(and(eq(trikeTerminalQueueTable.driverId, driverId), isNull(trikeTerminalQueueTable.leftAt)))
    .returning({
      id: trikeTerminalQueueTable.id,
      driverId: trikeTerminalQueueTable.driverId,
      terminalId: trikeTerminalQueueTable.terminalId,
    });
  return closed ?? null;
}

/**
 * Gives the driver back the place that accepting `tripId` closed: the same
 * entry, so the same turn in line. Only when they are on shift, wait nowhere
 * else and the terminal is open; else nothing happens. Call under the driver
 * lock, after the trip was cancelled over its fare. The queue sweeper still
 * drops them if they are out of the terminal by now.
 */
export async function restoreQueueEntry(trx: Transaction, tripId: number, driverId: string): Promise<boolean> {
  // Held against a concurrent close, as a join does (A4 a): it either finished
  // first (no row here) or closes the reopened entry with the rest.
  const open = await trx.execute<{ entry_id: number }>(sql`
    select q.id as entry_id
    from trike_terminals t
    join trike_terminal_queue q on q.terminal_id = t.id
    join trip_offer_attempts a on a.closed_queue_entry_id = q.id
    where a.trip_id = ${tripId} and a.driver_id = ${driverId} and q.driver_id = ${driverId}
      and t.status = 'open'
    for share of t`);
  const entryId = open.rows[0]?.entry_id;
  if (entryId === undefined) return false;
  const restored = await trx.execute(sql`
    update trike_terminal_queue q
    -- They answered this offer, so the missed offers in a row start again.
    set left_at = null, leave_reason = null, consecutive_expired_offers = 0
    from driver_profiles p
    where q.id = ${entryId} and q.leave_reason in ('accepted', 'trip')
      and p.user_id = q.driver_id and p.is_on_shift
      and not exists (select 1 from trike_terminal_queue o where o.driver_id = q.driver_id and o.left_at is null)
    returning q.id`);
  return restored.rows.length > 0;
}

/** Closes every open entry at a terminal. Call after locking the terminal row FOR UPDATE. */
export async function closeTerminalQueue(trx: Transaction, terminalId: number): Promise<ClosedEntry[]> {
  return trx
    .update(trikeTerminalQueueTable)
    .set({ leftAt: sql`now()`, leaveReason: "terminal_closed" })
    .where(
      and(eq(trikeTerminalQueueTable.terminalId, terminalId), isNull(trikeTerminalQueueTable.leftAt)),
    )
    .returning({
      id: trikeTerminalQueueTable.id,
      driverId: trikeTerminalQueueTable.driverId,
      terminalId: trikeTerminalQueueTable.terminalId,
    });
}

/** Deletes the out-of-radius marks of drivers whose entry closed (A4 e). Non-fatal. */
export async function clearQueueOutMarks(driverIds: readonly string[]): Promise<void> {
  if (driverIds.length === 0) return;
  try {
    await getRedis().del(...driverIds.map(queueOutKey));
  } catch (err) {
    logger.warn({ err, driverIds }, "Could not clear terminal queue out-of-radius marks (non-fatal)");
  }
}

/**
 * Radius tracking for a live `PUT /drivers/location` ping (A4 c). Batch
 * uploads never call this. A ping captured 2 minutes ago or more is ignored.
 * Outside the radius it sets `queue:out:<id>` to the server time with
 * NX + TTL, so only the first outside ping counts; back inside deletes it.
 */
export async function applyQueueRadiusPing(
  driverId: string,
  point: { lat: number; lon: number },
  capturedAt: Date,
  now: Date = new Date(),
): Promise<void> {
  if (now.getTime() - capturedAt.getTime() >= LIVE_POSITION_MAX_AGE_MS) return;
  try {
    const [entry] = await db
      .select({
        lat: sql<number>`ST_Y(${trikeTerminalsTable.position})`.mapWith(Number),
        lon: sql<number>`ST_X(${trikeTerminalsTable.position})`.mapWith(Number),
        radiusM: trikeTerminalsTable.radiusM,
      })
      .from(trikeTerminalQueueTable)
      .innerJoin(trikeTerminalsTable, eq(trikeTerminalsTable.id, trikeTerminalQueueTable.terminalId))
      .where(and(eq(trikeTerminalQueueTable.driverId, driverId), isNull(trikeTerminalQueueTable.leftAt)))
      .limit(1);
    if (!entry) return;
    const redis = getRedis();
    if (isInsideTerminal(point, entry)) {
      await redis.del(queueOutKey(driverId));
    } else {
      await redis.set(queueOutKey(driverId), String(now.getTime()), "EX", QUEUE_OUT_KEY_TTL_S, "NX");
    }
  } catch (err) {
    logger.warn({ err, driverId }, "Terminal queue radius check failed (non-fatal)");
  }
}

export interface QueueLineEntry {
  id: number;
  driverId: string;
  joinedAt: Date;
}

/** Open entries of one line, in queue order (joined_at, id). */
export async function loadQueueLine(
  terminalId: number,
  serviceClass: string,
): Promise<QueueLineEntry[]> {
  return db
    .select({
      id: trikeTerminalQueueTable.id,
      driverId: trikeTerminalQueueTable.driverId,
      joinedAt: trikeTerminalQueueTable.joinedAt,
    })
    .from(trikeTerminalQueueTable)
    .where(
      and(
        eq(trikeTerminalQueueTable.terminalId, terminalId),
        eq(trikeTerminalQueueTable.serviceClass, serviceClass),
        isNull(trikeTerminalQueueTable.leftAt),
      ),
    )
    .orderBy(asc(trikeTerminalQueueTable.joinedAt), asc(trikeTerminalQueueTable.id));
}

export interface DriverQueueState {
  terminal: { id: number; name: string; lat: number; lon: number; radiusM: number };
  serviceClass: string;
  place: number;
  waitingCount: number;
  joinedAt: string;
}

/** The driver's open queue entry with place and line size, or null. */
export async function loadDriverQueueState(driverId: string): Promise<DriverQueueState | null> {
  const [entry] = await db
    .select({
      terminalId: trikeTerminalQueueTable.terminalId,
      serviceClass: trikeTerminalQueueTable.serviceClass,
      joinedAt: trikeTerminalQueueTable.joinedAt,
      name: trikeTerminalsTable.name,
      lat: sql<number>`ST_Y(${trikeTerminalsTable.position})`.mapWith(Number),
      lon: sql<number>`ST_X(${trikeTerminalsTable.position})`.mapWith(Number),
      radiusM: trikeTerminalsTable.radiusM,
    })
    .from(trikeTerminalQueueTable)
    .innerJoin(trikeTerminalsTable, eq(trikeTerminalsTable.id, trikeTerminalQueueTable.terminalId))
    .where(and(eq(trikeTerminalQueueTable.driverId, driverId), isNull(trikeTerminalQueueTable.leftAt)))
    .limit(1);
  if (!entry) return null;

  const line = await loadQueueLine(entry.terminalId, entry.serviceClass);
  const place = placeInQueue(line, driverId);
  // Closed between the two reads: report "not queued" rather than a bogus place.
  if (place === null) return null;
  return {
    terminal: {
      id: entry.terminalId,
      name: entry.name,
      lat: entry.lat,
      lon: entry.lon,
      radiusM: entry.radiusM,
    },
    serviceClass: entry.serviceClass,
    place,
    waitingCount: line.length,
    joinedAt: entry.joinedAt.toISOString(),
  };
}

export type WaitingByClass = Record<TerminalQueueClass, number>;

/** Open-entry counts per terminal and line. Terminals with nobody waiting are absent. */
export async function waitingCountsByTerminal(
  terminalIds: readonly number[],
): Promise<Map<number, WaitingByClass>> {
  const counts = new Map<number, WaitingByClass>();
  if (terminalIds.length === 0) return counts;
  const rows = await db
    .select({
      terminalId: trikeTerminalQueueTable.terminalId,
      serviceClass: trikeTerminalQueueTable.serviceClass,
      n: sql<number>`count(*)::int`.mapWith(Number),
    })
    .from(trikeTerminalQueueTable)
    .where(
      and(
        inArray(trikeTerminalQueueTable.terminalId, [...terminalIds]),
        isNull(trikeTerminalQueueTable.leftAt),
      ),
    )
    .groupBy(trikeTerminalQueueTable.terminalId, trikeTerminalQueueTable.serviceClass);
  for (const row of rows) {
    const entry = counts.get(row.terminalId) ?? { ctrike: 0, etrike: 0 };
    if (row.serviceClass === "ctrike" || row.serviceClass === "etrike") entry[row.serviceClass] = row.n;
    counts.set(row.terminalId, entry);
  }
  return counts;
}

/* ------------------------------------------------------------------ */
/* Sweeper                                                             */
/* ------------------------------------------------------------------ */

export interface QueueSweepResult {
  outOfRadius: number;
  locationStale: number;
  offShift: number;
  terminalClosed: number;
}

type ClosedRow = { id: number; driver_id: string } & Record<string, unknown>;

const staleInterval = sql`(${QUEUE_STALE_DROP_MS}::int * interval '1 millisecond')`;

/** Candidates from the Redis marks: open entries out of the radius for 3 min or more. */
async function dueOutOfRadius(nowMs: number): Promise<number[]> {
  const open = await db
    .select({ id: trikeTerminalQueueTable.id, driverId: trikeTerminalQueueTable.driverId })
    .from(trikeTerminalQueueTable)
    .where(isNull(trikeTerminalQueueTable.leftAt));
  if (open.length === 0) return [];
  const marks = (await getRedis().mget(...open.map((e) => queueOutKey(e.driverId)))) ?? [];
  const due: number[] = [];
  open.forEach((entry, i) => {
    const raw = marks[i];
    const firstOutsideAt = raw == null ? null : Number(raw);
    if (shouldDropForRadius(firstOutsideAt, nowMs)) due.push(entry.id);
  });
  return due;
}

/**
 * One sweep. Each close is a single conditional statement on `left_at is
 * null` evaluated with DB `now()`, so it is idempotent and safe against a
 * concurrent join, leave or accept.
 */
export async function sweepTerminalQueues(nowMs: number = Date.now()): Promise<QueueSweepResult> {
  // 1. Out of radius for 3 minutes (needs Redis; without it this finds nothing).
  let outOfRadius: ClosedRow[] = [];
  try {
    const due = await dueOutOfRadius(nowMs);
    if (due.length > 0) {
      // Re-check the latest stored position at write time: a driver who
      // walked back inside since the mark was read keeps their place.
      const closed = await db.execute<ClosedRow>(sql`
        update trike_terminal_queue q
        set left_at = now(), leave_reason = 'out_of_radius'
        from trike_terminals t, driver_profiles p
        where q.id in (${sql.join(due.map((id) => sql`${id}`), sql`, `)})
          and q.left_at is null
          and t.id = q.terminal_id
          and p.user_id = q.driver_id
          and (p.current_lat is null or p.current_lon is null
               or ST_DistanceSphere(t.position, ST_SetSRID(ST_MakePoint(p.current_lon, p.current_lat), 4326)) > t.radius_m)
        returning q.id, q.driver_id`);
      outOfRadius = closed.rows;
    }
  } catch (err) {
    logger.warn({ err }, "Terminal queue out-of-radius sweep failed");
  }

  // 2. The phone has gone silent: no location within the dispatch window (C4).
  const stale = await db.execute<ClosedRow>(sql`
    update trike_terminal_queue q
    set left_at = now(), leave_reason = 'location_stale'
    from driver_profiles p
    where p.user_id = q.driver_id
      and q.left_at is null
      and (p.last_location_at is null or p.last_location_at < now() - ${staleInterval})
    returning q.id, q.driver_id`);

  // 3. Safety nets: shift ended or terminal closed by a path that missed the
  // entry. The pre-shift check plays no part (owner decision 2026-12-23).
  const offShift = await db.execute<ClosedRow>(sql`
    update trike_terminal_queue q
    set left_at = now(), leave_reason = 'offline'
    from driver_profiles p
    where p.user_id = q.driver_id and q.left_at is null
      and not p.is_on_shift
    returning q.id, q.driver_id`);
  const terminalClosed = await db.execute<ClosedRow>(sql`
    update trike_terminal_queue q
    set left_at = now(), leave_reason = 'terminal_closed'
    from trike_terminals t
    where t.id = q.terminal_id and q.left_at is null and t.status <> 'open'
    returning q.id, q.driver_id`);

  const closedDrivers = [...outOfRadius, ...stale.rows, ...offShift.rows, ...terminalClosed.rows].map(
    (row) => row.driver_id,
  );
  await clearQueueOutMarks(closedDrivers);

  const result: QueueSweepResult = {
    outOfRadius: outOfRadius.length,
    locationStale: stale.rows.length,
    offShift: offShift.rows.length,
    terminalClosed: terminalClosed.rows.length,
  };
  if (closedDrivers.length > 0) logger.info(result, "Terminal queue sweep closed entries");
  return result;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

async function sweepOnce(): Promise<void> {
  if (running) return; // never overlap passes in this process
  running = true;
  try {
    // ...nor across API instances (rule 8).
    await runExclusive("queue-sweeper", () => sweepTerminalQueues());
  } catch (err) {
    logger.error({ err }, "Terminal queue sweep failed");
  } finally {
    running = false;
  }
}

export function startQueueSweeper(): void {
  if (timer) return;
  if (!process.env.REDIS_URL) {
    // A4 (f): the no-op Redis proxy returns null for every mark, so the
    // out-of-radius rule can never fire. Only the stale-location rule runs.
    logger.warn(
      "REDIS_URL is not set: terminal queue out-of-radius detection is off; only the stale-location rule applies",
    );
  }
  timer = setInterval(() => void sweepOnce(), QUEUE_SWEEP_INTERVAL_MS);
  timer.unref();
  logger.info({ intervalMs: QUEUE_SWEEP_INTERVAL_MS }, "Terminal queue sweeper started");
}

export function stopQueueSweeper(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
