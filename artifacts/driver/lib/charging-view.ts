import { distanceMeters } from "./cancel-reasons";
import type { DataView } from "./lgu-signal";

/** What the Charging tab shows. Pure, so it runs under node:test. */
export interface StationLike {
  id: string;
  name: string;
  lat: number;
  lon: number;
  distanceKm: number | null;
}

export type ChargingView<T> =
  | { kind: "loading" }
  | { kind: "no_signal" }
  | { kind: "error" }
  | { kind: "empty" }
  /** `saved`: from the phone, with no signal to update it. */
  | { kind: "list"; stations: T[]; saved: boolean };

function stationList<T extends StationLike>(value: unknown): T[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(
    (s): s is T =>
      !!s &&
      typeof s === "object" &&
      typeof s.id === "string" &&
      typeof s.name === "string" &&
      Number.isFinite(s.lat) &&
      Number.isFinite(s.lon),
  );
}

/** The tab's own copy, as read from the phone. */
export function parseStations<T extends StationLike>(raw: string | null): T[] | null {
  if (!raw) return null;
  try {
    return stationList<T>(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * The saved list to fall back on. The request carries the driver's position,
 * so the answer saved at one place is not found at another: the tab's own copy
 * comes first, then the newest answer saved for any place. `undefined`: the
 * tab's own copy is still being read.
 */
export function savedStations<T extends StationLike>(
  own: T[] | null | undefined,
  queries: readonly { data: unknown; updatedAt: number }[],
): T[] | null | undefined {
  if (own) return own;
  const newest = queries
    .map((q) => ({ stations: stationList<T>(q.data), updatedAt: q.updatedAt }))
    .filter((q) => q.stations !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return newest?.stations ?? own;
}

export function chargingView<T extends StationLike>(input: {
  view: DataView;
  /** The server's list. At a new place it is the last one, until the new one is there. */
  data: T[] | undefined;
  saved: T[] | null | undefined;
}): ChargingView<T> {
  const { view, data, saved } = input;
  if (data && view !== "saved" && view !== "no_signal") {
    return data.length > 0 ? { kind: "list", stations: data, saved: false } : { kind: "empty" };
  }
  if (view === "error") return { kind: "error" };
  const stations = data ?? saved;
  if (stations && stations.length > 0) return { kind: "list", stations, saved: view !== "loading" };
  if (view === "loading" || stations === undefined) return { kind: "loading" };
  // An empty saved list is old news: it does not mean there are none now.
  return { kind: "no_signal" };
}

/** A saved list as seen from here: nearest first, or by name without a position. */
export function stationsByDistance<T extends StationLike>(
  stations: readonly T[],
  at: { lat: number; lon: number } | null,
): T[] {
  return stations
    .map((s) => ({ ...s, distanceKm: at ? Math.round(distanceMeters(at, s) / 100) / 10 : null }))
    .sort((a, b) =>
      a.distanceKm !== null && b.distanceKm !== null ? a.distanceKm - b.distanceKm : a.name.localeCompare(b.name),
    );
}
