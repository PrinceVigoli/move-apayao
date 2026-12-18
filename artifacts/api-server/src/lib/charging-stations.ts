import { haversineMeters } from "./trail-distance";

export const APAYAO_BOUNDS = {
  minLat: 17.5,
  maxLat: 18.7,
  minLon: 120.7,
  maxLon: 121.8,
} as const;

export const OUTSIDE_APAYAO_MESSAGE =
  "Location must be inside Apayao. Check that latitude and longitude are not swapped.";

/** True when the point lies inside Apayao's bounding box (edges included). A
 * swapped lat/lon lands far outside it, so this also catches that mistake. */
export function isInsideApayao(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= APAYAO_BOUNDS.minLat &&
    lat <= APAYAO_BOUNDS.maxLat &&
    lon >= APAYAO_BOUNDS.minLon &&
    lon <= APAYAO_BOUNDS.maxLon
  );
}

/** Stations that serve the given class. A null class (e.g. an admin) sees all. */
export function stationsForClass<T extends { serves: readonly string[] }>(
  stations: readonly T[],
  serviceClass: string | null,
): T[] {
  if (serviceClass === null) return [...stations];
  return stations.filter((s) => s.serves.includes(serviceClass));
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/**
 * Adds `distanceKm` (rounded to 0.1) and sorts nearest first. With no origin
 * the distance is null and the order is by name. Does not mutate the input.
 */
export function sortStationsForDriver<T extends { name: string; lat: number; lon: number }>(
  stations: readonly T[],
  origin: { lat: number; lon: number } | null,
): Array<T & { distanceKm: number | null }> {
  if (!origin) {
    return [...stations].sort(byName).map((s) => ({ ...s, distanceKm: null }));
  }
  return stations
    .map((s) => {
      const meters = haversineMeters(origin, s);
      return { station: s, meters, distanceKm: Math.round(meters / 100) / 10 };
    })
    .sort((a, b) => a.meters - b.meters || byName(a.station, b.station))
    .map(({ station, distanceKm }) => ({ ...station, distanceKm }));
}
