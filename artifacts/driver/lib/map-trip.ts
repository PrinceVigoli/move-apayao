import type { MapPoint } from "./map-region";

/**
 * How a trip is drawn: along the road when the server sent one, else straight
 * from pickup to drop-off, which must not look like a road.
 */
export function tripLine<P extends MapPoint>(
  pickup: P | undefined,
  dropoff: P | undefined,
  road: P[] | null,
): { road: P[]; straight: [P, P] | null } {
  if (!pickup || !dropoff) return { road: [], straight: null };
  return road && road.length > 1 ? { road, straight: null } : { road: [], straight: [pickup, dropoff] };
}

/**
 * The places a map is about, as a short string (to about a metre). The vehicle
 * is not one of them: it moves all the time.
 */
export function mapPlacesKey(places: readonly (MapPoint | undefined)[]): string {
  return places.map((p) => (p ? `${p.latitude.toFixed(5)},${p.longitude.toFixed(5)}` : "")).join("|");
}

/** What the map is framed on: the trip when there is one, else every point. A dotted line's ends always join. */
export function mapFramePoints(input: {
  pickup?: MapPoint;
  dropoff?: MapPoint;
  straightLine?: readonly MapPoint[];
  others: readonly MapPoint[];
}): MapPoint[] {
  const { pickup, dropoff, straightLine = [], others } = input;
  if (pickup && dropoff) return [pickup, dropoff, ...straightLine];
  return [...(pickup ? [pickup] : []), ...(dropoff ? [dropoff] : []), ...others, ...straightLine];
}
