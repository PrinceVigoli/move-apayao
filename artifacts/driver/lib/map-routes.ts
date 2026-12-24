import type { MapLine, MapRoutesResponse, PublicServiceMap } from "@workspace/api-client-react";
import { isMissingEndpoint, roadsFromServiceMap, type OlderMapRoads } from "./old-server";

/**
 * The road lines the LGU map draws. They come from GET /map/routes; a server
 * without it still has the e-trike lines in GET /public/service-map. Pure, so
 * it runs under node:test; hooks/useMapRoutes.ts does the loading.
 */
export interface MapRoads {
  routes: MapRoutesResponse | null;
  older: OlderMapRoads | null;
}

/** `missing`: the server has no /map/routes. */
export function mapRoads(input: {
  routes?: MapRoutesResponse;
  missing: boolean;
  older?: PublicServiceMap;
}): MapRoads {
  if (input.routes && !input.missing) return { routes: input.routes, older: null };
  return { routes: null, older: input.older ? roadsFromServiceMap(input.older) : null };
}

export interface EtrikeRoad {
  polyline: string;
  /** With the distance of each stop along it; null from an old server. */
  line: MapLine | null;
}

/** The driver's own route, as GET /drivers/me/etrike-route or the phone knows it. */
export interface EtrikeRouteStops {
  id: number;
  stopsVersion?: number | null;
  stops: readonly { sequence: number; lat: number; lon: number }[];
}

/** About 10 cm. */
const SAME_PLACE_DEG = 1e-6;

function samePlaces(route: EtrikeRouteStops, others: readonly { lat: number; lon: number }[]): boolean {
  const mine = [...route.stops].sort((a, b) => a.sequence - b.sequence);
  return (
    mine.length === others.length &&
    mine.every(
      (s, i) => Math.abs(s.lat - others[i].lat) < SAME_PLACE_DEG && Math.abs(s.lon - others[i].lon) < SAME_PLACE_DEG,
    )
  );
}

/**
 * The road of the driver's route. A line belongs to the stops it was made for,
 * so a line made for other stops is not used.
 *
 * `null`: the server knows no road. `undefined`: no answer that fits (yet).
 */
export function etrikeRoad(roads: MapRoads, route: EtrikeRouteStops): EtrikeRoad | null | undefined {
  const found = roads.routes?.etrikeRoutes.find((r) => r.id === route.id);
  if (found) {
    const inOrder = [...found.stops].sort((a, b) => a.sequence - b.sequence);
    const same = route.stopsVersion != null ? found.stopsVersion === route.stopsVersion : samePlaces(route, inOrder);
    if (!same) return undefined;
    return found.line ? { polyline: found.line.polyline, line: found.line } : null;
  }
  const older = roads.older?.etrikeRoutes.find((r) => r.id === route.id);
  if (!older || !samePlaces(route, older.stops)) return undefined;
  return older.polyline ? { polyline: older.polyline, line: null } : null;
}

/**
 * The road to draw: the one just loaded, else the one kept on the phone if it
 * was made for these stops. Null: the stops are joined with dashes.
 */
export function etrikeLine(
  roads: MapRoads,
  route: EtrikeRouteStops,
  saved: { route: { id: number }; stops: EtrikeRouteStops["stops"]; polyline: string | null } | null | undefined,
): string | null {
  const road = etrikeRoad(roads, route);
  if (road !== undefined) return road?.polyline ?? null;
  if (saved?.route.id !== route.id) return null;
  return samePlaces(route, [...saved.stops].sort((a, b) => a.sequence - b.sequence)) ? saved.polyline : null;
}

/** The e-jeep's road in one direction. Null: not known, so the stops are joined with dashes. */
export function ejeepLine(roads: MapRoads, direction: string): string | null {
  return roads.routes?.ejeep?.directions.find((d) => d.direction === direction)?.line?.polyline ?? null;
}

/** Roads rarely change. */
export const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

export interface RoadsState {
  status: string;
  error: unknown;
}

/** After a failure sooner: the driver may lose the signal for the rest of the shift. */
export function roadsRefetchMs({ status, error }: RoadsState): number {
  return status === "error" && !isMissingEndpoint(error) ? 60_000 : SIX_HOURS_MS;
}

/** Lines are loaded, but not for this route with these stops: ask again. */
export function roadsOutOfDate(roads: MapRoads, route: EtrikeRouteStops | null): boolean {
  return route !== null && (roads.routes ?? roads.older) !== null && etrikeRoad(roads, route) === undefined;
}
