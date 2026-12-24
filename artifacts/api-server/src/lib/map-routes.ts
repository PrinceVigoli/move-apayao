import { createHash } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { db, ETRIKE_SERVICE, loopRoutesTable, type FixedLoopStop } from "@workspace/db";
import { directionLabels, loopLine } from "./etrike";
import { loadStopsByRoute } from "./etrike-routes-db";
import { loadService, published } from "./fixed-loop";
import { HOP_RADIUS_M, lineForRun, type StopLine } from "./road-line";

/**
 * The routes and road lines the apps draw (release 2, contract 4.2). The
 * phones keep this answer, so it never carries a vehicle, driver, plate or
 * position; and a passenger can pick a spot on any line in it, so an e-jeep
 * road nobody checked and a straight-line guess are left out.
 */

/** Shown wherever one of our own lines is drawn: they come from OpenStreetMap roads. */
const ATTRIBUTION = "© OpenStreetMap contributors";

type EjeepService = NonNullable<Awaited<ReturnType<typeof loadService>>>["service"];

function ejeepDirection(service: EjeepService, direction: "to_asc" | "to_pudtol", stops: FixedLoopStop[]) {
  const line = lineForRun(service, { direction, stops });
  return {
    direction,
    stops: stops.map((s) => ({ key: s.key, name: s.name, lat: s.lat ?? null, lon: s.lon ?? null })),
    line,
    noLineReason: line ? null : ("not_ready" as const),
  };
}

async function ejeepRoute() {
  const row = await loadService();
  if (!row || !published(row)) return null;
  const { service } = row;
  return {
    serviceId: service.id,
    name: service.name,
    unitLabel: service.unitLabel,
    directions: [ejeepDirection(service, "to_asc", service.outboundStops), ejeepDirection(service, "to_pudtol", service.returnStops)],
  };
}

/** One entry per stop: the line itself also ends at stop 1. */
const onlyStops = (line: StopLine, count: number): StopLine =>
  ({ ...line, stopMeasuresM: line.stopMeasuresM.slice(0, count), stopPinned: line.stopPinned.slice(0, count) });

/** Read as one snapshot, so the stops, their version and the road belong together. */
function etrikeRoutes() {
  return db.transaction(async (tx) => {
    const routes = await tx.select().from(loopRoutesTable)
      .where(and(eq(loopRoutesTable.service, ETRIKE_SERVICE), eq(loopRoutesTable.isActive, true)))
      .orderBy(asc(loopRoutesTable.name), asc(loopRoutesTable.id));
    const stopsOf = await loadStopsByRoute(tx, routes.map((route) => route.id));
    return routes.map((route) => {
      const stops = stopsOf.get(route.id) ?? [];
      const labels = directionLabels(stops);
      const line = route.distanceSource === "haversine_fallback" ? null : loopLine(route.routePolyline, stops);
      return {
        id: route.id,
        name: route.name,
        fare: route.baseFare,
        municipality: route.municipality,
        stopsVersion: route.stopsVersion,
        stops: stops.map(({ id, name, sequence, lat, lon, isEnd }) => ({ id, name, sequence, lat, lon, isEnd, directionLabel: labels.get(id)! })),
        line: line && onlyStops(line, stops.length),
      };
    });
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function loadMapRoutes() {
  const routes = {
    hopRadiusM: HOP_RADIUS_M,
    attribution: ATTRIBUTION,
    ejeep: await ejeepRoute(),
    etrikeRoutes: await etrikeRoutes(),
  };
  return { version: createHash("sha256").update(JSON.stringify(routes)).digest("hex").slice(0, 16), ...routes };
}
