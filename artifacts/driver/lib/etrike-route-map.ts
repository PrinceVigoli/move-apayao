/**
 * The route map on the e-trike Route tab (ruling C7, owner 2026-12-23): the
 * stops as numbered pins with their waiting counts, the line joining them in
 * loop order, and the region that fits them (plus the driver when known).
 *
 * Pure (no React Native import) so it runs under node:test. The full-screen
 * map (components/LguRouteMap.tsx) uses `etrikeLguStops`, with the road line
 * from lib/lgu-map.ts.
 */
import {
  type EtrikeHomeState,
  etrikeStopRows,
  sortStops,
  type EtrikeStopLike,
} from "./etrike-route-view";
import { stopPoint, type LguMapStop } from "./lgu-map";
import { regionFor, type MapPoint, type MapRegion } from "./map-region";
import { vehicleIconName } from "./vehicle-icon";

export interface EtrikeMapStopLike extends EtrikeStopLike {
  lat: number;
  lon: number;
}

/** One stop pin; the shape RouteMap's stops mode draws (`RouteMapStop`). */
export interface EtrikeMapMarker {
  id: number;
  /** 1-based place in loop order, drawn on the pin. */
  ordinal: number;
  coordinate: MapPoint;
  /** Callout title. */
  title: string;
  /** Callout line: "towards … · N waiting". */
  description: string;
  waitingCount: number;
  isNext: boolean;
  isLast: boolean;
  accessibilityLabel: string;
}

/** The e-trike glyph for the driver's own pin. */
export const ETRIKE_MAP_VEHICLE_ICON = vehicleIconName({ serviceClass: "etrike" });

/** Map height on the Route tab: about 37% of the window, so the stop list stays in view. */
export const ETRIKE_MAP_HEIGHT_SHARE = 0.37;
export const ETRIKE_MAP_MIN_HEIGHT = 220;
export const ETRIKE_MAP_MAX_HEIGHT = 420;

function hasPosition(s: { lat: number; lon: number }): boolean {
  return (
    Number.isFinite(s.lat) &&
    Number.isFinite(s.lon) &&
    Math.abs(s.lat) <= 90 &&
    Math.abs(s.lon) <= 180
  );
}

function toPoint(s: { lat: number; lon: number }): MapPoint {
  return { latitude: s.lat, longitude: s.lon };
}

/** Stops with a usable position, in ascending `sequence` (ruling C4). */
function mappableStops<T extends EtrikeMapStopLike>(stops: readonly T[]): T[] {
  return sortStops(stops).filter(hasPosition);
}

/**
 * One pin per stop in loop order. Next / last follow the stop list
 * (`etrikeStopRows`), so the map and the list never disagree.
 */
export function etrikeMapMarkers(
  stops: readonly EtrikeMapStopLike[],
  lastStopId: number | null,
): EtrikeMapMarker[] {
  const rows = new Map(etrikeStopRows(stops, lastStopId).map((r) => [r.id, r]));
  const sorted = sortStops(stops);
  const markers: EtrikeMapMarker[] = [];
  sorted.forEach((s, i) => {
    if (!hasPosition(s)) return;
    const row = rows.get(s.id)!;
    markers.push({
      id: s.id,
      ordinal: i + 1,
      coordinate: toPoint(s),
      title: s.name,
      description: `${s.directionLabel} · ${row.waitingText}`,
      waitingCount: Math.max(0, Math.trunc(s.waitingCount ?? 0)),
      isNext: row.isNext,
      isLast: row.isLast,
      accessibilityLabel: [
        s.name,
        s.directionLabel,
        row.waitingLabel,
        row.isNext ? "Next stop" : null,
        row.isLast ? "Last stop" : null,
      ]
        .filter(Boolean)
        .join(", "),
    });
  });
  return markers;
}

/** The same stops for the full-screen map. A stop without a pin keeps its number but is not drawn. */
export function etrikeLguStops(stops: readonly EtrikeMapStopLike[], lastStopId: number | null): LguMapStop[] {
  const rows = new Map(etrikeStopRows(stops, lastStopId).map((r) => [r.id, r]));
  return sortStops(stops).flatMap((s, i) => {
    const coordinate = stopPoint(s);
    if (!coordinate) return [];
    const row = rows.get(s.id);
    return {
      key: String(s.id),
      ordinal: i + 1,
      coordinate,
      title: s.name,
      // A loop: the stops before the last one come round again, so none is "passed".
      state: row?.isLast ? "lastReached" : row?.isNext ? "next" : "later",
      badge: s.waitingCount === null ? null : Math.max(0, Math.trunc(s.waitingCount)),
    };
  });
}

/**
 * The stops joined in sequence; with 3 or more the line closes back to the
 * first stop, as e-trike routes are loops. Fewer than 2 stops: no line.
 */
export function etrikeRouteLine(stops: readonly EtrikeMapStopLike[]): MapPoint[] {
  const points = mappableStops(stops).map(toPoint);
  if (points.length < 2) return [];
  return points.length >= 3 ? [...points, points[0]] : points;
}

/** Fits every stop, plus the driver when known (RouteMap's region math). */
export function etrikeMapRegion(
  stops: readonly EtrikeMapStopLike[],
  driver: MapPoint | null,
): MapRegion {
  const points = mappableStops(stops).map(toPoint);
  return regionFor(driver ? [...points, driver] : points);
}

export function etrikeMapLabel(stopCount: number): string {
  return `Route map: ${stopCount} ${stopCount === 1 ? "stop" : "stops"}`;
}

export function etrikeMapHeight(windowHeight: number): number {
  if (!Number.isFinite(windowHeight)) return ETRIKE_MAP_MIN_HEIGHT;
  const h = Math.round(windowHeight * ETRIKE_MAP_HEIGHT_SHARE);
  return Math.min(ETRIKE_MAP_MAX_HEIGHT, Math.max(ETRIKE_MAP_MIN_HEIGHT, h));
}

/** No map while loading, after a failed first fetch, or without an assignment. */
export function showEtrikeMap(state: EtrikeHomeState): boolean {
  return state === "assigned";
}
