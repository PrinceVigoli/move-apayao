import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { auditLogsTable, db, fixedLoopServicesTable as services, loopRoutesTable, loopVehiclesTable, type FixedLoopRoadLine } from "@workspace/db";
import { FixedLoopError, type Transaction } from "./fixed-loop";
import { FIXED_LOOP_KEY } from "./fixed-loop-schedule";
import { adminServiceView, lockService } from "./fixed-loop-stops-db";
import { fetchOsrmLine, type OsrmLineOptions } from "./osrm-line";
import { allPins, builtLine, fitsAsSavedLoop, lineForStops, splitSavedLoop, type BuiltLine, type LinePoint } from "./road-line";

/**
 * Saving the e-jeep's road line, one line per direction (release 2). The owner
 * confirmed that the e-jeep takes the older saved loop, so the line is copied
 * from there; an admin then checks each direction on the map and says yes. A
 * line can also be made from the stops by the road service (OSRM), which picks
 * its own fastest road.
 */

type Service = typeof services.$inferSelect;
export type RoadDirection = "outbound" | "return";
export type RoadLineChange = { service: ReturnType<typeof adminServiceView>; changed: boolean };

const COLUMN = { outbound: "outboundLine", return: "returnLine" } as const;
const STOPS = { outbound: "outboundStops", return: "returnStops" } as const;

/**
 * The older saved loop, found by its shape and never by its id: a legacy route
 * that ends where it starts and passes every e-jeep stop that has a map pin.
 * The route the e-jeep itself is on wins; otherwise there must be only one.
 */
async function findSavedLoop(tx: Transaction, service: Service): Promise<{ id: number; polyline: string }> {
  const stops = [...service.outboundStops, ...service.returnStops];
  const routes = await tx.select({ id: loopRoutesTable.id, polyline: loopRoutesTable.routePolyline }).from(loopRoutesTable)
    .where(and(
      isNull(loopRoutesTable.service),
      isNotNull(loopRoutesTable.routePolyline),
      // Old rows have no distance_source; a plain <> would leave them out.
      sql`${loopRoutesTable.distanceSource} is distinct from 'haversine_fallback'`,
    )).orderBy(asc(loopRoutesTable.id));
  const loops = routes.flatMap(({ id, polyline }) => (polyline && fitsAsSavedLoop(polyline, stops) ? [{ id, polyline }] : []));
  const [vehicle] = await tx.select({ routeId: loopVehiclesTable.routeId }).from(loopVehiclesTable).where(eq(loopVehiclesTable.id, service.vehicleId));
  const loop = loops.find(({ id }) => id === vehicle?.routeId) ?? (loops.length === 1 ? loops[0] : undefined);
  if (loop) return loop;
  if (loops.length === 0) throw new FixedLoopError(409, "The saved loop was not found.", "SAVED_LOOP_NOT_FOUND");
  throw new FixedLoopError(409, "More than one saved loop passes the stops.", "SAVED_LOOP_UNCLEAR");
}

/** The same road again keeps the admin's "Yes"; another road must be checked. */
function savedLoopLine(stored: FixedLoopRoadLine | null, line: BuiltLine, sourceRouteId: number, now: string): FixedLoopRoadLine {
  const same = stored?.polyline === line.polyline ? stored : null;
  return { ...line, source: "saved_loop", sourceRouteId, builtAt: same?.builtAt ?? now, confirmedAt: same?.confirmedAt ?? null };
}

/** Copies the saved loop, cut at ASC, as the line of both directions. Doing it again changes nothing. */
export async function copySavedLoop(actorId: string, serviceKey = FIXED_LOOP_KEY): Promise<RoadLineChange> {
  return db.transaction(async tx => {
    const service = await lockService(tx, serviceKey);
    const loop = await findSavedLoop(tx, service);
    const halves = splitSavedLoop(loop.polyline, service.outboundStops, service.returnStops);
    if (!halves) throw new FixedLoopError(409, "The saved loop does not match the stops. Check the ASC pin.", "SAVED_LOOP_UNCLEAR");
    const now = new Date().toISOString();
    const lines = {
      outboundLine: savedLoopLine(service.outboundLine, halves.outbound, loop.id, now),
      returnLine: savedLoopLine(service.returnLine, halves.return, loop.id, now),
    };
    if (isDeepStrictEqual(lines, { outboundLine: service.outboundLine, returnLine: service.returnLine })) {
      return { service: adminServiceView(service), changed: false };
    }
    const [saved] = await tx.update(services).set(lines).where(eq(services.id, service.id)).returning();
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      action: "fixed_loop.road_line_built",
      metadata: {
        serviceId: service.id, source: "saved_loop", routeId: loop.id,
        lengthM: { outbound: halves.outbound.lengthM, return: halves.return.lengthM },
      },
    });
    return { service: adminServiceView(saved!), changed: true };
  });
}

/** "Yes, this is the road": only for the line the admin looked at, told by its `builtAt`. */
export async function confirmRoadLine(actorId: string, direction: RoadDirection, builtAt: string, serviceKey = FIXED_LOOP_KEY): Promise<RoadLineChange> {
  return db.transaction(async tx => {
    const service = await lockService(tx, serviceKey);
    const line = service[COLUMN[direction]];
    // Stops saved meanwhile may no longer be on this road.
    if (!line || line.builtAt !== builtAt || !lineForStops(line, service[STOPS[direction]])) {
      throw new FixedLoopError(409, "The road line changed. Check the map again.", "LINE_CHANGED");
    }
    if (line.confirmedAt) return { service: adminServiceView(service), changed: false };
    const [saved] = await tx.update(services)
      .set({ [COLUMN[direction]]: { ...line, confirmedAt: new Date().toISOString() } })
      .where(eq(services.id, service.id)).returning();
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      action: "fixed_loop.road_line_confirmed",
      metadata: { serviceId: service.id, direction, lengthM: line.lengthM },
    });
    return { service: adminServiceView(saved!), changed: true };
  });
}

type RoadFromStops = { direction: RoadDirection; pins: LinePoint[]; line: BuiltLine };

/** Saves lines made from the stops; null when those stops changed while the road service worked. */
async function saveFromStops(actorId: string, serviceKey: string, roads: RoadFromStops[]): Promise<RoadLineChange | null> {
  return db.transaction(async tx => {
    const service = await lockService(tx, serviceKey);
    if (!roads.every(({ direction, pins }) => isDeepStrictEqual(allPins(service[STOPS[direction]]), pins))) return null;
    const builtAt = new Date().toISOString();
    const lines = Object.fromEntries(roads.map(({ direction, line }): [string, FixedLoopRoadLine] =>
      [COLUMN[direction], { ...line, source: "osrm", sourceRouteId: null, builtAt, confirmedAt: null }]));
    const [saved] = await tx.update(services).set(lines).where(eq(services.id, service.id)).returning();
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      action: "fixed_loop.road_line_built",
      metadata: {
        serviceId: service.id, source: "osrm", routeId: null,
        lengthM: Object.fromEntries(roads.map(({ direction, line }) => [direction, line.lengthM])),
      },
    });
    return { service: adminServiceView(saved!), changed: true };
  });
}

/**
 * Makes the line of every direction whose stops all have a map pin with the
 * road service. All of them or nothing; the lines must be checked again, even
 * when the road is the same. The road service is asked outside the transaction.
 */
export async function rebuildRoadLines(actorId: string, serviceKey = FIXED_LOOP_KEY, options: OsrmLineOptions = {}): Promise<RoadLineChange> {
  // A second time only when an admin saved other stops during the first.
  for (let attempt = 0; attempt < 2; attempt++) {
    const [service] = await db.select().from(services).where(eq(services.key, serviceKey));
    if (!service) throw new FixedLoopError(404, "The e-jeep service has not been set up yet.");
    const ready = (["outbound", "return"] as const).flatMap(direction => {
      const pins = allPins(service[STOPS[direction]]);
      return pins ? [{ direction, pins }] : [];
    });
    if (ready.length === 0) throw new FixedLoopError(409, "Every stop in a direction needs a map pin first.", "STOPS_NEED_PINS");
    const roads = (await Promise.all(ready.map(async ({ direction, pins }) => {
      const road = await fetchOsrmLine(pins, options);
      const line = road && builtLine(road.points);
      return line ? [{ direction, pins, line }] : [];
    }))).flat();
    if (roads.length < ready.length) {
      throw new FixedLoopError(503, "The road service did not answer. Nothing was changed. Try again in a minute.", "ROAD_SERVICE_UNAVAILABLE");
    }
    const saved = await saveFromStops(actorId, serviceKey, roads);
    if (saved) return saved;
  }
  throw new FixedLoopError(503, "The stops changed while the road line was being made. Nothing was changed. Try again.", "ROAD_SERVICE_UNAVAILABLE");
}
