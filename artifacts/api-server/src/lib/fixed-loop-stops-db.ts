import { and, asc, eq, gt, gte, inArray, or, sql } from "drizzle-orm";
import { auditLogsTable, db, fixedLoopReservationsTable as reservations, fixedLoopRunsTable as runs, fixedLoopServicesTable as services } from "@workspace/db";
import { FIXED_LOOP_KEY } from "./fixed-loop-schedule";
import { FixedLoopError, type Transaction } from "./fixed-loop";
import { manilaDate } from "./manila-time";
import { roadLineView } from "./road-line";
import {
  countRunOutcomesByDirection, LIST_OF_RUN, MAX_STOP_NAME, MAX_STOPS, MIN_STOPS, prepareStops, runStopsOutcome, sameStops,
  STOP_PIN_BOUNDS, stopsVersion, type RunDirection, type StopLists, type UpdateFixedLoopStopsInput,
} from "./fixed-loop-stops";

type Service = typeof services.$inferSelect;
type Reader = Pick<typeof db, "select">;

export const STOPS_VERSION_CONFLICT = "STOPS_VERSION_CONFLICT";

export function adminServiceView(service: Service) {
  const stops = { outboundStops: service.outboundStops, returnStops: service.returnStops };
  return {
    id: service.id, name: service.name, unitLabel: service.unitLabel, enabled: service.enabled,
    ...stops, version: stopsVersion(stops),
    roadLines: {
      outbound: roadLineView(service.outboundLine, service.outboundStops),
      return: roadLineView(service.returnLine, service.returnStops),
    },
  };
}

/** The service row, held until the transaction ends: every admin edit of the stops or the road line starts here. */
export async function lockService(tx: Transaction, serviceKey: string): Promise<Service> {
  const [service] = await tx.select().from(services).where(eq(services.key, serviceKey)).for("update");
  if (!service) throw new FixedLoopError(404, "The e-jeep service has not been set up yet.");
  return service;
}

/** Departures a save could affect: every one not finished, cancelled or from an earlier day. */
async function upcomingRuns(reader: Reader, serviceId: number, now: Date) {
  const rows = await reader.select({
    id: runs.id, direction: runs.direction, stops: runs.stops, status: runs.status, departureAt: runs.departureAt, serviceDate: runs.serviceDate,
  }).from(runs).where(and(
    eq(runs.serviceId, serviceId),
    or(inArray(runs.status, ["boarding", "on_route"]), and(eq(runs.status, "scheduled"), gte(runs.serviceDate, manilaDate(now)))),
  ));
  // A separate grouped count: drizzle writes columns inside a select-list sql``
  // without their table, so a correlated subquery there compared the
  // reservation's own id instead of the run's and always counted 0.
  const reserved = await reservationCounts(reader, rows.map(row => row.id));
  return rows.map(row => ({ ...row, direction: row.direction as RunDirection, reservationCount: reserved.get(row.id) ?? 0 }));
}

/** Reservation rows of any status per run id. */
async function reservationCounts(reader: Reader, runIds: number[]) {
  if (!runIds.length) return new Map<number, number>();
  const counts = await reader.select({ runId: reservations.runId, n: sql<number>`count(*)::int` }).from(reservations)
    .where(inArray(reservations.runId, runIds)).groupBy(reservations.runId);
  return new Map(counts.map(c => [c.runId, Number(c.n)]));
}

/** The service list a departure in `direction` uses after a save. */
const listFor = (lists: StopLists, direction: string) => lists[LIST_OF_RUN[direction as RunDirection]];

export async function adminStopsResponse(serviceKey = FIXED_LOOP_KEY) {
  const [service] = await db.select().from(services).where(eq(services.key, serviceKey));
  if (!service) throw new FixedLoopError(404, "The e-jeep service has not been set up yet.");
  const now = new Date();
  return {
    service: adminServiceView(service),
    upcomingDepartures: countRunOutcomesByDirection(await upcomingRuns(db, service.id, now), now),
    limits: { minStops: MIN_STOPS, maxStops: MAX_STOPS, maxNameLength: MAX_STOP_NAME },
    pinBounds: STOP_PIN_BOUNDS,
  };
}

/**
 * Saves new stop lists for the e-jeep service in one transaction.
 *
 * Lock order is the service row, then its runs, the same as run control
 * (routes/fixed-loop.ts). A booking locks only its run and reads the service
 * without a lock, so the two cannot deadlock: a booking holding a candidate
 * run makes this wait, and the reservation count below (a new statement under
 * READ COMMITTED) then sees its reservation, so that run keeps its stops. A
 * booking that arrives after this locked the run waits and then reads the run
 * as committed; if it names its stop keys (pickupKey, dropoffKey) and the run
 * switched, it is refused rather than booked on other stops.
 *
 * Only departures whose stops actually differ from the new list for their
 * direction are rewritten or counted as kept, so an edit to one direction
 * leaves the other direction's departures alone.
 */
export async function updateServiceStops(actorId: string, body: UpdateFixedLoopStopsInput, serviceKey = FIXED_LOOP_KEY) {
  return db.transaction(async tx => {
    const service = await lockService(tx, serviceKey);
    const before = { outboundStops: service.outboundStops, returnStops: service.returnStops };
    const previousVersion = stopsVersion(before);
    if (body.expectedVersion !== previousVersion) {
      throw new FixedLoopError(409, "Another admin changed the e-jeep stops after you opened them. Reload to see the latest stops, then make your changes again.", STOPS_VERSION_CONFLICT);
    }
    // Keys that departures still carry are never given to a new stop.
    const addsStops = [...body.outboundStops, ...body.returnStops].some(stop => !stop.key?.trim());
    const retiredKeys = addsStops
      ? (await tx.execute<{ key: string | null }>(sql`select distinct stop->>'key' as key from ${runs}, jsonb_array_elements(${runs.stops}) as stop where ${runs.serviceId} = ${service.id}`))
        .rows.flatMap(row => (row.key ? [row.key] : []))
      : [];
    const prepared = prepareStops(before, body, retiredKeys);
    if (!prepared.ok) throw new FixedLoopError(400, prepared.error);
    const after = prepared.value;
    const version = stopsVersion(after);
    if (version === previousVersion) {
      return { service: adminServiceView(service), changed: false, departuresUpdated: 0, departuresKept: 0, updatedRunIds: [] as number[] };
    }

    const now = new Date();
    const candidates = await tx.select({ id: runs.id, direction: runs.direction, stops: runs.stops, status: runs.status, departureAt: runs.departureAt, serviceDate: runs.serviceDate })
      .from(runs)
      .where(and(eq(runs.serviceId, service.id), eq(runs.status, "scheduled"), gt(runs.departureAt, now)))
      .orderBy(asc(runs.id))
      .for("update");
    const reserved = await reservationCounts(tx, candidates.map(r => r.id));
    const switching = candidates.filter(run =>
      runStopsOutcome({ ...run, reservationCount: reserved.get(run.id) ?? 0 }, now) === "update" && !sameStops(run.stops, listFor(after, run.direction)));

    for (const [direction, stops] of [["to_asc", after.outboundStops], ["to_pudtol", after.returnStops]] as const) {
      const ids = switching.filter(r => r.direction === direction).map(r => r.id);
      if (!ids.length) continue;
      // Scheduled runs have no measured distance yet; clear it anyway so a
      // figure can never describe stops the run no longer has. The
      // computed-at version is left alone so it only moves forward.
      await tx.update(runs).set({ stops, currentStopIndex: 0, distanceKm: null, distanceSource: null }).where(inArray(runs.id, ids));
    }
    const [saved] = await tx.update(services).set(after).where(eq(services.id, service.id)).returning();

    const departuresUpdated = switching.length;
    const departuresKept = (await upcomingRuns(tx, service.id, now))
      .filter(run => runStopsOutcome(run, now) === "keep" && !sameStops(run.stops, listFor(after, run.direction))).length;
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      action: "fixed_loop.stops_updated",
      metadata: { serviceId: service.id, previousVersion, version, before, after, departuresUpdated, departuresKept },
    });
    return { service: adminServiceView(saved!), changed: true, departuresUpdated, departuresKept, updatedRunIds: switching.map(r => r.id) };
  });
}
