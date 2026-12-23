/**
 * The public service map (`GET /api/public/service-map`, contract §3) and the
 * map layers the website draws from it. Pure: no fetch, no `import.meta.env`.
 */

export interface PublicServiceMap {
  ejeep: {
    name: string;
    stops: Array<{ name: string; lat: number | null; lon: number | null }>;
  } | null;
  etrikeRoutes: Array<{
    id: number;
    name: string;
    polyline: string | null;
    stops: Array<{ name: string; lat: number; lon: number }>;
  }>;
}

export interface LatLng {
  lat: number;
  lng: number;
}

export interface CoverageLayer {
  key: string;
  kind: "ejeep" | "etrike";
  name: string;
  path: LatLng[];
  stops: Array<{ name: string; position: LatLng }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCoordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isEjeepStop(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    (value.lat === null || isCoordinate(value.lat)) &&
    (value.lon === null || isCoordinate(value.lon))
  );
}

function isEtrikeStop(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    isCoordinate(value.lat) &&
    isCoordinate(value.lon)
  );
}

function isEtrikeRoute(value: unknown): boolean {
  return (
    isRecord(value) &&
    Number.isInteger(value.id) &&
    typeof value.name === "string" &&
    (value.polyline === null || typeof value.polyline === "string") &&
    Array.isArray(value.stops) &&
    value.stops.every(isEtrikeStop)
  );
}

export function isPublicServiceMap(value: unknown): value is PublicServiceMap {
  if (!isRecord(value)) return false;
  const { ejeep, etrikeRoutes } = value;
  const ejeepOk =
    ejeep === null ||
    (isRecord(ejeep) &&
      typeof ejeep.name === "string" &&
      Array.isArray(ejeep.stops) &&
      ejeep.stops.every(isEjeepStop));
  return (
    ejeepOk && Array.isArray(etrikeRoutes) && etrikeRoutes.every(isEtrikeRoute)
  );
}

/** A decoded road line is used only when it is a real line on the globe. */
function isDrawablePath(path: LatLng[]): boolean {
  return (
    path.length >= 2 &&
    path.every(
      (point) =>
        Number.isFinite(point.lat) &&
        Number.isFinite(point.lng) &&
        Math.abs(point.lat) <= 90 &&
        Math.abs(point.lng) <= 180,
    )
  );
}

export function coverageLayers(map: PublicServiceMap | null): CoverageLayer[] {
  if (!map) return [];
  const layers: CoverageLayer[] = [];

  if (map.ejeep) {
    const stops = map.ejeep.stops.flatMap((stop) =>
      stop.lat !== null && stop.lon !== null
        ? [{ name: stop.name, position: { lat: stop.lat, lng: stop.lon } }]
        : [],
    );
    // Outbound then return-only places, not a ring: no closing segment.
    if (stops.length > 0)
      layers.push({
        key: "ejeep",
        kind: "ejeep",
        name: map.ejeep.name,
        path: stops.map((stop) => stop.position),
        stops,
      });
  }

  for (const route of map.etrikeRoutes) {
    if (route.stops.length === 0) continue;
    const stops = route.stops.map((stop) => ({
      name: stop.name,
      position: { lat: stop.lat, lng: stop.lon },
    }));
    const decoded = route.polyline ? decodeGooglePolyline(route.polyline) : [];
    const positions = stops.map((stop) => stop.position);
    // E-trike routes loop, so a line drawn through the stops closes on stop 1.
    const fromStops =
      positions.length >= 3 ? [...positions, positions[0]!] : positions;
    layers.push({
      key: `etrike-${route.id}`,
      kind: "etrike",
      name: route.name,
      path: isDrawablePath(decoded) ? decoded : fromStops,
      stops,
    });
  }

  return layers;
}

/** Every layer's path points, for fitting the map to all routes. */
export function coveragePoints(layers: readonly CoverageLayer[]): LatLng[] {
  return layers.flatMap((layer) => layer.path);
}

export function decodeGooglePolyline(
  encoded: string,
): Array<{ lat: number; lng: number }> {
  const path: Array<{ lat: number; lng: number }> = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    latitude += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    longitude += result & 1 ? ~(result >> 1) : result >> 1;
    path.push({ lat: latitude / 1e5, lng: longitude / 1e5 });
  }

  return path;
}
