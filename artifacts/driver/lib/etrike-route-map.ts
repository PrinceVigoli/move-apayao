/**
 * The e-trike route as pins on the full-screen LGU map: the stops in loop
 * order with the people at them, and whoever waits on the road between them.
 * The line comes from lib/lgu-map.ts.
 *
 * Pure (no React Native import) so it runs under node:test.
 */
import { type EtrikeSpot, etrikeStopRows, sortStops, type EtrikeStopLike } from "./etrike-route-view";
import { stopPoint, type LguMapStop } from "./lgu-map";
import type { MapPoint } from "./map-region";

export interface EtrikeMapStopLike extends EtrikeStopLike {
  lat: number;
  lon: number;
}

/**
 * One pin per stop, as in the stop list. A stop without a usable place keeps
 * its number but is not drawn.
 */
export function etrikeLguStops(stops: readonly EtrikeMapStopLike[], lastStopId: number | null): LguMapStop[] {
  const rows = new Map(etrikeStopRows(stops, lastStopId).map((r) => [r.id, r]));
  return sortStops(stops).flatMap((s) => {
    const coordinate = stopPoint(s);
    const row = rows.get(s.id);
    if (!coordinate || !row) return [];
    return {
      key: String(s.id),
      ordinal: row.ordinal,
      coordinate,
      title: s.name,
      // A loop: the stops before the last one come round again, so none is "passed".
      state: row.isLast ? "lastReached" : row.isNext ? "next" : "later",
      badge: row.waiting,
    };
  });
}

/** People waiting between stops. The server gives no name or photo, so there is none. */
export function etrikePeople(
  spots: readonly EtrikeSpot[],
): { id: string; coordinate: MapPoint; label: null; isLive: false }[] {
  return spots.flatMap((spot) => {
    const coordinate = stopPoint(spot);
    return coordinate ? { id: `spot-${spot.id}`, coordinate, label: null, isLive: false as const } : [];
  });
}

export function etrikeMapLabel(stopCount: number): string {
  return `Route map: ${stopCount} ${stopCount === 1 ? "stop" : "stops"}`;
}
