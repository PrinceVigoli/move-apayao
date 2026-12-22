import { and, asc, eq } from "drizzle-orm";
import { db, ETRIKE_SERVICE, loopRoutesTable, type FixedLoopStop } from "@workspace/db";
import type { PublicServiceMap } from "./etrike";
import { loadRouteStops } from "./etrike-routes-db";
import { loadService, published } from "./fixed-loop";

/**
 * What the public website's service map shows (spec §5.6): the e-jeep's
 * stops and the active e-trike routes. No vehicle, driver, plate or position.
 */

/** The e-jeep's outbound stops in order, then the return-only stops; a stop without a pin has null coordinates. */
export function ejeepPublicStops(service: { outboundStops: FixedLoopStop[]; returnStops: FixedLoopStop[] }): NonNullable<PublicServiceMap["ejeep"]>["stops"] {
  const listed = new Set(service.outboundStops.map((stop) => stop.key));
  const stops = [...service.outboundStops, ...service.returnStops.filter((stop) => !listed.has(stop.key))];
  return stops.map((stop) => ({ name: stop.name, lat: stop.lat ?? null, lon: stop.lon ?? null }));
}

export async function loadPublicServiceMap(): Promise<PublicServiceMap> {
  const [service, routes] = await Promise.all([
    loadService(),
    db
      .select({ id: loopRoutesTable.id, name: loopRoutesTable.name, polyline: loopRoutesTable.routePolyline })
      .from(loopRoutesTable)
      .where(and(eq(loopRoutesTable.service, ETRIKE_SERVICE), eq(loopRoutesTable.isActive, true)))
      .orderBy(asc(loopRoutesTable.name), asc(loopRoutesTable.id)),
  ]);
  const etrikeRoutes = await Promise.all(
    routes.map(async (route) => ({
      id: route.id,
      name: route.name,
      polyline: route.polyline,
      stops: (await loadRouteStops(db, route.id)).map((stop) => ({ name: stop.name, lat: stop.lat, lon: stop.lon })),
    })),
  );
  return {
    ejeep: service && published(service) ? { name: service.service.name, stops: ejeepPublicStops(service.service) } : null,
    etrikeRoutes,
  };
}
