import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  auditLogsTable,
  db,
  driverProfilesTable,
  ETRIKE_SERVICE,
  fixedLoopServicesTable,
  loopRoutesTable,
  loopStopsTable,
  loopVehiclesTable,
  usersTable,
  type LoopRoute,
} from "@workspace/db";
import { withDriverLock, type Transaction } from "./driver-lock";
import {
  directionLabels,
  type AdminEtrikeRoute,
  type CreateEtrikeRouteInput,
  type EtrikeRouteSummary,
  type EtrikeStop,
  type EtrikeStopPoint,
  type ReplaceEtrikeStopsInput,
  type UpdateEtrikeRouteInput,
} from "./etrike";
import { syncDutySession } from "./etrike-duty-db";
// etrike-live imports loadLiveEtrikeDrivers from here; both sides use the other only inside functions.
import { clearEtrikeLiveState } from "./etrike-live";
import { EtrikeError, endWaits, waitingCountsByStop, type WaitingCount } from "./etrike-waits-db";
import { ETRIKE_LIVE_FRESH_MS } from "./freshness";
import { computeDrivingLegs, summariseLegs, type DrivingLegs } from "./google-routes";
import { fetchOsrmLine } from "./osrm-line";
import { isUniqueViolation } from "./pg-errors";
import { builtLine } from "./road-line";
import { getBestDriverLocations } from "./vehicles";

/**
 * E-trike routes, their versioned stop lists and driver assignments (spec
 * §5.3, contract §3). An e-trike route is a `loop_routes` row with
 * `service = 'etrike'`; every function here treats any other row (the
 * e-jeep's route 1 included) as not found. Stops are retired, never deleted,
 * because waits point at them.
 *
 * Lock order: the driver lock, then the route row. Route edits take only the
 * route row and sync assigned drivers after commit, one transaction each.
 */

type Reader = Transaction | typeof db;

export type EtrikeStopRow = EtrikeStopPoint & { sequence: number };

/** A live e-trike on its route (no driver name: callers decide what to show). */
export type LiveEtrikeDriver = { vehicleId: number; routeId: number; driverId: string; plateNumber: string | null;
  lat: number; lon: number; capturedAt: Date };

/** The 409 body for a `loop_vehicles` row the e-jeep service uses (also the legacy loops delete). */
export const EJEEP_VEHICLE_BODY = { code: "EJEEP_VEHICLE", error: "This vehicle runs the e-jeep and can't be removed here." } as const;

const routeNotFound = () => new EtrikeError(404, "Route not found");
const notEtrikeDriver = () =>
  new EtrikeError(400, "Only approved, active e-trike drivers can be assigned.", "NOT_ETRIKE_DRIVER");
const alreadyAssigned = (routeId: number) =>
  new EtrikeError(409, "This driver is already assigned to a route.", "ALREADY_ASSIGNED", { routeId });
const versionConflict = (currentVersion: number) =>
  new EtrikeError(409, "Another admin changed these stops. Reload to see the latest.", "STOPS_VERSION_CONFLICT", { currentVersion });

const isUuid = (value: string) => z.string().uuid().safeParse(value).success;
const isEtrike = eq(loopRoutesTable.service, ETRIKE_SERVICE);
const joinEtrikeRoute = and(eq(loopRoutesTable.id, loopVehiclesTable.routeId), isEtrike);

async function audit(trx: Transaction, actorId: string, action: string, metadata: Record<string, unknown>,
  targetUserId: string | null = null): Promise<void> {
  await trx.insert(auditLogsTable).values({ actorUserId: actorId, action, targetUserId, metadata });
}

// ---- Reads ----

/** Active stops of the given routes, each in sequence order. */
export async function loadStopsByRoute(reader: Reader, routeIds: number[]): Promise<Map<number, EtrikeStopRow[]>> {
  const byRoute = new Map<number, EtrikeStopRow[]>();
  if (routeIds.length === 0) return byRoute;
  const rows = await reader
    .select({
      routeId: loopStopsTable.routeId,
      id: loopStopsTable.id,
      name: loopStopsTable.name,
      sequence: loopStopsTable.sequence,
      lat: loopStopsTable.lat,
      lon: loopStopsTable.lon,
      isEnd: loopStopsTable.isEnd,
      legSecondsToNext: loopStopsTable.legSecondsToNext,
      legMetersToNext: loopStopsTable.legMetersToNext,
    })
    .from(loopStopsTable)
    .where(and(inArray(loopStopsTable.routeId, routeIds), eq(loopStopsTable.isActive, true)))
    .orderBy(asc(loopStopsTable.routeId), asc(loopStopsTable.sequence));
  for (const { routeId, ...stop } of rows) {
    const list = byRoute.get(routeId) ?? [];
    list.push(stop);
    byRoute.set(routeId, list);
  }
  return byRoute;
}

/** The route's active stops, by sequence. */
export async function loadRouteStops(reader: Reader, routeId: number): Promise<EtrikeStopRow[]> {
  return (await loadStopsByRoute(reader, [routeId])).get(routeId) ?? [];
}

/** The contract `EtrikeStop`s of a route's active stops, with live waits per stop. */
export function toEtrikeStops(stops: EtrikeStopRow[], waiting: Map<number, WaitingCount>): EtrikeStop[] {
  const labels = directionLabels(stops);
  return stops.map((s) => ({
    id: s.id,
    name: s.name,
    sequence: s.sequence,
    lat: s.lat,
    lon: s.lon,
    isEnd: s.isEnd,
    directionLabel: labels.get(s.id)!,
    waitingCount: waiting.get(s.id)?.all ?? 0,
    spotWaitingCount: waiting.get(s.id)?.atSpots ?? 0,
  }));
}

/**
 * The one "live" rule for e-trikes: an assigned `loop_vehicles` row on an
 * e-trike route whose driver is class etrike, on shift, and has a best
 * position (tracker first, then phone) under ETRIKE_LIVE_FRESH_MS old.
 */
export async function loadLiveEtrikeDrivers(routeIds: number[], nowMs = Date.now()): Promise<LiveEtrikeDriver[]> {
  if (routeIds.length === 0) return [];
  const assigned = await db
    .select({
      vehicleId: loopVehiclesTable.id,
      routeId: loopVehiclesTable.routeId,
      driverId: loopVehiclesTable.driverId,
      plateNumber: driverProfilesTable.plateNumber,
    })
    .from(loopVehiclesTable)
    .innerJoin(loopRoutesTable, joinEtrikeRoute)
    .innerJoin(
      driverProfilesTable,
      and(eq(driverProfilesTable.userId, loopVehiclesTable.driverId), eq(driverProfilesTable.serviceClass, "etrike")),
    )
    .where(inArray(loopVehiclesTable.routeId, routeIds))
    .orderBy(asc(loopVehiclesTable.id));
  const locations = await getBestDriverLocations(assigned.map((a) => a.driverId));
  return assigned.flatMap((a) => {
    const location = locations.get(a.driverId);
    if (!location?.isOnShift || location.capturedAt.getTime() < nowMs - ETRIKE_LIVE_FRESH_MS) return [];
    return [{ ...a, lat: location.lat, lon: location.lon, capturedAt: location.capturedAt }];
  });
}

/** Live vehicles per route (routes without any are absent). */
export async function liveVehicleCounts(routeIds: number[]): Promise<Map<number, number>> {
  const counts = new Map<number, number>();
  for (const { routeId } of await loadLiveEtrikeDrivers(routeIds)) counts.set(routeId, (counts.get(routeId) ?? 0) + 1);
  return counts;
}

/** The contract `EtrikeRouteSummary` of a route row. */
export function toEtrikeRouteSummary(route: LoopRoute, stopCount: number, liveVehicleCount: number): EtrikeRouteSummary {
  return { id: route.id, name: route.name, fare: route.baseFare, municipality: route.municipality, stopCount, liveVehicleCount };
}

/** Active e-trike routes, by name. */
export async function activeEtrikeRoutes(reader: Reader = db): Promise<LoopRoute[]> {
  return reader
    .select()
    .from(loopRoutesTable)
    .where(and(isEtrike, eq(loopRoutesTable.isActive, true)))
    .orderBy(asc(loopRoutesTable.name), asc(loopRoutesTable.id));
}

/** Active e-trike routes with how many stops and live e-trikes each has. */
export async function listEtrikeRouteSummaries(): Promise<EtrikeRouteSummary[]> {
  const routes = await activeEtrikeRoutes();
  const ids = routes.map((r) => r.id);
  if (ids.length === 0) return [];
  const [stopCounts, live] = await Promise.all([
    db
      .select({ routeId: loopStopsTable.routeId, count: sql<number>`count(*)::int` })
      .from(loopStopsTable)
      .where(and(inArray(loopStopsTable.routeId, ids), eq(loopStopsTable.isActive, true)))
      .groupBy(loopStopsTable.routeId),
    liveVehicleCounts(ids),
  ]);
  const stops = new Map(stopCounts.map((s) => [s.routeId, s.count]));
  return routes.map((r) => toEtrikeRouteSummary(r, stops.get(r.id) ?? 0, live.get(r.id) ?? 0));
}

/** The e-trike route row, or null (another kind of route, missing, or inactive with `activeOnly`). */
export async function loadEtrikeRouteRow(routeId: number, opts: { activeOnly: boolean }): Promise<LoopRoute | null> {
  const [route] = await db
    .select()
    .from(loopRoutesTable)
    .where(and(eq(loopRoutesTable.id, routeId), isEtrike, opts.activeOnly ? eq(loopRoutesTable.isActive, true) : undefined));
  return route ?? null;
}

async function toAdminRoutes(routes: LoopRoute[]): Promise<AdminEtrikeRoute[]> {
  const ids = routes.map((r) => r.id);
  if (ids.length === 0) return [];
  const [stopsByRoute, waiting, live, assignments] = await Promise.all([
    loadStopsByRoute(db, ids),
    waitingCountsByStop(ids),
    liveVehicleCounts(ids),
    db
      .select({
        routeId: loopVehiclesTable.routeId,
        vehicleId: loopVehiclesTable.id,
        driverId: loopVehiclesTable.driverId,
        driverName: sql<string>`coalesce(${usersTable.fullName}, ${usersTable.email})`,
        plateNumber: driverProfilesTable.plateNumber,
      })
      .from(loopVehiclesTable)
      .innerJoin(usersTable, eq(usersTable.id, loopVehiclesTable.driverId))
      .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, loopVehiclesTable.driverId))
      .where(inArray(loopVehiclesTable.routeId, ids))
      .orderBy(asc(loopVehiclesTable.id)),
  ]);
  return routes.map((route) => {
    const stops = stopsByRoute.get(route.id) ?? [];
    return {
      ...toEtrikeRouteSummary(route, stops.length, live.get(route.id) ?? 0),
      description: route.description,
      isActive: route.isActive,
      stopsVersion: route.stopsVersion,
      polyline: route.routePolyline,
      stops: toEtrikeStops(stops, waiting),
      assignments: assignments.filter((a) => a.routeId === route.id).map(({ routeId: _routeId, ...a }) => a),
    };
  });
}

/** One e-trike route for admins, active or not; 404 for any other route. */
export async function adminEtrikeRoute(routeId: number): Promise<AdminEtrikeRoute> {
  const route = await loadEtrikeRouteRow(routeId, { activeOnly: false });
  if (!route) throw routeNotFound();
  return (await toAdminRoutes([route]))[0]!;
}

/** Every e-trike route for admins, active and inactive, by name (never route 1). */
export async function listAdminEtrikeRoutes(): Promise<AdminEtrikeRoute[]> {
  const routes = await db.select().from(loopRoutesTable).where(isEtrike).orderBy(asc(loopRoutesTable.name), asc(loopRoutesTable.id));
  return toAdminRoutes(routes);
}

// ---- Route and stop edits ----

/**
 * Road legs round the loop: stop i's leg goes to stop i+1, the last stop's back
 * to the first. From Google, else from our own road service. With neither, the
 * legs are straight-line guesses and there is no line. It takes 13 seconds at
 * most (8 and 5): the admin page relies on that when its answer gets lost
 * (MAY_STILL_COME_MS in pages/etrike-routes.tsx).
 */
async function legsFor(stops: { lat: number; lon: number }[]): Promise<DrivingLegs> {
  const loop = [...stops, stops[0]!].map(({ lat, lon }) => ({ lat, lon }));
  const legs = await computeDrivingLegs(loop);
  if (legs.source !== "haversine_fallback") return legs;
  const road = await fetchOsrmLine(loop);
  const line = road && builtLine(road.points);
  return line ? summariseLegs(road.legs, line.polyline, "osrm") : legs;
}

const routeGeometry = (legs: DrivingLegs) => ({
  routePolyline: legs.encodedPolyline,
  distanceKm: legs.distanceKm,
  routeDurationSeconds: legs.durationSeconds,
  distanceSource: legs.source,
});

const stopValues = (stop: { name: string; lat: number; lon: number; isEnd: boolean }, index: number, legs: DrivingLegs) => ({
  name: stop.name,
  lat: stop.lat,
  lon: stop.lon,
  isEnd: stop.isEnd,
  sequence: index + 1,
  legSecondsToNext: legs.legs[index]!.seconds,
  legMetersToNext: legs.legs[index]!.meters,
});

/** Creates an active e-trike route at stops version 1; every stop is new (ruling R11). */
export async function createEtrikeRoute(actorId: string, body: CreateEtrikeRouteInput): Promise<AdminEtrikeRoute> {
  const legs = await legsFor(body.stops);
  const routeId = await db.transaction(async (trx) => {
    const [route] = await trx
      .insert(loopRoutesTable)
      .values({
        name: body.name,
        description: body.description ?? null,
        baseFare: body.fare,
        municipality: body.municipality ?? null,
        service: ETRIKE_SERVICE,
        stopsVersion: 1,
        ...routeGeometry(legs),
      })
      .returning({ id: loopRoutesTable.id });
    const id = route!.id;
    await trx.insert(loopStopsTable).values(body.stops.map((stop, i) => ({ routeId: id, ...stopValues(stop, i, legs) })));
    await audit(trx, actorId, "etrike.route_created", { routeId: id, name: body.name, stops: body.stops.length });
    return id;
  });
  return adminEtrikeRoute(routeId);
}

/**
 * Writes only the keys present in the body (`null` clears description or
 * municipality; `fare` is the route's `base_fare`). Deactivating cancels the
 * route's live waits. A change of `isActive` then re-syncs each assigned
 * driver's duty session after commit, under that driver's lock.
 */
export async function updateEtrikeRoute(actorId: string, routeId: number, body: UpdateEtrikeRouteInput): Promise<AdminEtrikeRoute> {
  const changed = (Object.keys(body) as (keyof UpdateEtrikeRouteInput)[]).filter((k) => body[k] !== undefined).sort();
  await db.transaction(async (trx) => {
    const [route] = await trx
      .select({ name: loopRoutesTable.name })
      .from(loopRoutesTable)
      .where(and(eq(loopRoutesTable.id, routeId), isEtrike))
      .for("update");
    if (!route) throw routeNotFound();
    await trx
      .update(loopRoutesTable)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.fare !== undefined ? { baseFare: body.fare } : {}),
        ...(body.municipality !== undefined ? { municipality: body.municipality } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(loopRoutesTable.id, routeId));
    if (body.isActive === false) await endWaits(trx, { routeId }, "route_inactive");
    await audit(trx, actorId, "etrike.route_updated", { routeId, name: route.name, changed });
  });

  if (body.isActive !== undefined) {
    const assigned = await db
      .select({ driverId: loopVehiclesTable.driverId })
      .from(loopVehiclesTable)
      .where(eq(loopVehiclesTable.routeId, routeId))
      .orderBy(asc(loopVehiclesTable.driverId));
    for (const { driverId } of assigned) {
      await db.transaction(async (trx) => {
        await withDriverLock(trx, driverId);
        await syncDutySession(trx, driverId);
      });
    }
  }
  return adminEtrikeRoute(routeId);
}

/**
 * Replaces the route's stop list when `expectedVersion` is still current.
 * Listed ids must be active stops of this route and keep their id (and their
 * waits); active stops left out are retired and their waits cancelled.
 */
export async function replaceEtrikeStops(actorId: string, routeId: number, body: ReplaceEtrikeStopsInput): Promise<AdminEtrikeRoute> {
  // Refuse a missing route or a stale version before the (billed) road-legs call; both are checked again under the lock.
  const current = await loadEtrikeRouteRow(routeId, { activeOnly: false });
  if (!current) throw routeNotFound();
  if (current.stopsVersion !== body.expectedVersion) throw versionConflict(current.stopsVersion);
  const legs = await legsFor(body.stops);

  await db.transaction(async (trx) => {
    const [route] = await trx
      .select({ name: loopRoutesTable.name, stopsVersion: loopRoutesTable.stopsVersion })
      .from(loopRoutesTable)
      .where(and(eq(loopRoutesTable.id, routeId), isEtrike))
      .for("update");
    if (!route) throw routeNotFound();
    if (route.stopsVersion !== body.expectedVersion) throw versionConflict(route.stopsVersion);

    const active = await trx
      .select({ id: loopStopsTable.id })
      .from(loopStopsTable)
      .where(and(eq(loopStopsTable.routeId, routeId), eq(loopStopsTable.isActive, true)))
      .orderBy(asc(loopStopsTable.id));
    const activeIds = new Set(active.map((s) => s.id));
    const kept = body.stops.flatMap((s) => (s.id === undefined ? [] : [s.id]));
    for (const id of kept) {
      if (!activeIds.has(id)) throw new EtrikeError(400, `Stop ${id} is not on this route.`);
    }
    const keptIds = new Set(kept);
    const retired = active.map((s) => s.id).filter((id) => !keptIds.has(id));

    if (retired.length > 0) {
      await trx.update(loopStopsTable).set({ isActive: false }).where(inArray(loopStopsTable.id, retired));
      await endWaits(trx, { stopIds: retired }, "stop_retired");
    }
    // The active (route, sequence) index is not deferrable: park kept stops out of 1..40 before renumbering.
    if (kept.length > 0) {
      await trx
        .update(loopStopsTable)
        .set({ sequence: sql`${loopStopsTable.sequence} + 1000` })
        .where(inArray(loopStopsTable.id, kept));
    }
    const added: number[] = [];
    for (const [i, stop] of body.stops.entries()) {
      const values = stopValues(stop, i, legs);
      if (stop.id !== undefined) {
        await trx.update(loopStopsTable).set(values).where(eq(loopStopsTable.id, stop.id));
      } else {
        const [row] = await trx.insert(loopStopsTable).values({ routeId, ...values }).returning({ id: loopStopsTable.id });
        added.push(row!.id);
      }
    }
    const version = route.stopsVersion + 1;
    await trx
      .update(loopRoutesTable)
      .set({ stopsVersion: version, ...routeGeometry(legs), updatedAt: sql`now()` })
      .where(eq(loopRoutesTable.id, routeId));
    await audit(trx, actorId, "etrike.stops_replaced", { routeId, name: route.name, version, kept, added, retired });
  });
  return adminEtrikeRoute(routeId);
}

// ---- Driver assignments ----

/** Assigns an approved, active e-trike driver to the route (one route per driver) and opens their duty session if on shift. */
export async function assignEtrikeDriver(actorId: string, routeId: number, driverId: string): Promise<AdminEtrikeRoute> {
  try {
    await db.transaction(async (trx) => {
      await withDriverLock(trx, driverId);
      const [route] = await trx
        .select({ id: loopRoutesTable.id })
        .from(loopRoutesTable)
        .where(and(eq(loopRoutesTable.id, routeId), isEtrike))
        .for("share");
      if (!route) throw routeNotFound();
      if (!isUuid(driverId)) throw notEtrikeDriver();
      const [driver] = await trx
        .select({ id: usersTable.id })
        .from(usersTable)
        .innerJoin(driverProfilesTable, eq(driverProfilesTable.userId, usersTable.id))
        .where(and(
          eq(usersTable.id, driverId),
          eq(usersTable.role, "driver"),
          eq(usersTable.isActive, true),
          eq(driverProfilesTable.approvalStatus, "approved"),
          eq(driverProfilesTable.serviceClass, "etrike"),
        ));
      if (!driver) throw notEtrikeDriver();
      const [existing] = await trx
        .select({ routeId: loopVehiclesTable.routeId })
        .from(loopVehiclesTable)
        .where(eq(loopVehiclesTable.driverId, driverId));
      if (existing) throw alreadyAssigned(existing.routeId);

      const [vehicle] = await trx
        .insert(loopVehiclesTable)
        .values({ routeId, driverId, status: "idle" })
        .returning({ id: loopVehiclesTable.id });
      await syncDutySession(trx, driverId);
      await audit(trx, actorId, "etrike.driver_assigned", { routeId, vehicleId: vehicle!.id }, driverId);
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // A writer without the driver lock (the legacy loops page) assigned the driver first.
    const [existing] = await db
      .select({ routeId: loopVehiclesTable.routeId })
      .from(loopVehiclesTable)
      .where(eq(loopVehiclesTable.driverId, driverId));
    if (!existing) throw err;
    throw alreadyAssigned(existing.routeId);
  }
  return adminEtrikeRoute(routeId);
}

/** Whether the e-jeep service runs on this `loop_vehicles` row. */
export async function isEjeepVehicle(reader: Reader, vehicleId: number): Promise<boolean> {
  const [row] = await reader
    .select({ id: fixedLoopServicesTable.id })
    .from(fixedLoopServicesTable)
    .where(eq(fixedLoopServicesTable.vehicleId, vehicleId))
    .limit(1);
  return row !== undefined;
}

/** The `loop_vehicles` row `vehicleId` on e-trike route `routeId`. */
function findAssignment(reader: Reader, routeId: number, vehicleId: number) {
  return reader
    .select({ driverId: loopVehiclesTable.driverId })
    .from(loopVehiclesTable)
    .innerJoin(loopRoutesTable, joinEtrikeRoute)
    .where(and(eq(loopVehiclesTable.id, vehicleId), eq(loopVehiclesTable.routeId, routeId)));
}

/**
 * Removes a driver from the route, closes their duty session and, after
 * commit, forgets their last stop and Full flag; never the e-jeep's vehicle row.
 */
export async function unassignEtrikeDriver(actorId: string, routeId: number, vehicleId: number): Promise<AdminEtrikeRoute> {
  const notFound = () => new EtrikeError(404, "Assignment not found");
  const [row] = await findAssignment(db, routeId, vehicleId);
  if (!row) throw notFound();
  await db.transaction(async (trx) => {
    await withDriverLock(trx, row.driverId);
    const [locked] = await findAssignment(trx, routeId, vehicleId).for("update", { of: loopVehiclesTable });
    if (locked?.driverId !== row.driverId) throw notFound();
    if (await isEjeepVehicle(trx, vehicleId)) throw new EtrikeError(409, EJEEP_VEHICLE_BODY.error, EJEEP_VEHICLE_BODY.code);
    await trx.delete(loopVehiclesTable).where(eq(loopVehiclesTable.id, vehicleId));
    await syncDutySession(trx, row.driverId);
    await audit(trx, actorId, "etrike.driver_unassigned", { routeId, vehicleId }, row.driverId);
  });
  await clearEtrikeLiveState(row.driverId);
  return adminEtrikeRoute(routeId);
}

/** Deletes the driver's assignment to an e-trike route, in `trx`. Returns that route's id, or null when there was none. */
export async function removeEtrikeAssignment(trx: Transaction, driverId: string): Promise<number | null> {
  const etrikeRoutes = trx.select({ id: loopRoutesTable.id }).from(loopRoutesTable).where(isEtrike);
  const [removed] = await trx
    .delete(loopVehiclesTable)
    .where(and(eq(loopVehiclesTable.driverId, driverId), inArray(loopVehiclesTable.routeId, etrikeRoutes)))
    .returning({ routeId: loopVehiclesTable.routeId });
  return removed?.routeId ?? null;
}

/** The driver's e-trike assignment with what the live paths need to know, or null when unassigned. */
export async function loadDriverEtrikeAssignment(driverId: string): Promise<{ vehicleId: number; routeId: number;
  stopsVersion: number; routePolyline: string | null; routeActive: boolean; onShift: boolean; serviceClass: string } | null> {
  const [row] = await db
    .select({
      vehicleId: loopVehiclesTable.id,
      routeId: loopVehiclesTable.routeId,
      stopsVersion: loopRoutesTable.stopsVersion,
      routePolyline: loopRoutesTable.routePolyline,
      routeActive: loopRoutesTable.isActive,
      onShift: driverProfilesTable.isOnShift,
      serviceClass: driverProfilesTable.serviceClass,
    })
    .from(loopVehiclesTable)
    .innerJoin(loopRoutesTable, joinEtrikeRoute)
    .innerJoin(driverProfilesTable, eq(driverProfilesTable.userId, loopVehiclesTable.driverId))
    .where(eq(loopVehiclesTable.driverId, driverId));
  return row ?? null;
}
