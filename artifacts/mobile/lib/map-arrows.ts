/**
 * Small arrows along a loop line, so people see which way the vehicle goes.
 * Pure, so it is unit tested with node:test.
 */
import type { LatLng } from "./map-focus";

/** `bearing`: degrees clockwise from north. */
export type ArrowPoint = LatLng & { bearing: number };

export const ARROW_EVERY_M = 600;
export const ARROW_MAX = 24;

const RAD = Math.PI / 180;
const EARTH_RADIUS_M = 6_371_000;

/** The corners of an arrow in dp, to the right of its middle and ahead of it: tip, right, notch, left. */
const SHAPE = [
  [0, 7.5],
  [6, -7],
  [0, -4.5],
  [-6, -7],
] as const;

/** How much ground lies under one dp of the map. */
export function metresPerDp(zoom: number, latitude: number): number {
  return (2 * Math.PI * EARTH_RADIUS_M * Math.cos(latitude * RAD)) / (256 * 2 ** zoom);
}

/** The corners of an arrow on the ground, for a polygon: a marker would take the taps meant for the map. */
export function arrowShape(arrow: ArrowPoint, metresPerDp: number): LatLng[] {
  const sin = Math.sin(arrow.bearing * RAD);
  const cos = Math.cos(arrow.bearing * RAD);
  return SHAPE.map(([right, ahead]) => {
    const east = (right * cos + ahead * sin) * metresPerDp;
    const north = (ahead * cos - right * sin) * metresPerDp;
    return {
      latitude: arrow.latitude + north / (RAD * EARTH_RADIUS_M),
      longitude: arrow.longitude + east / (RAD * EARTH_RADIUS_M * Math.cos(arrow.latitude * RAD)),
    };
  });
}

/**
 * One arrow every `everyM` metres, at most `max` (then spread evenly). They
 * start half a step in, so none sits on the first or last stop.
 */
export function arrowPoints(coords: readonly LatLng[], everyM: number, max: number): ArrowPoint[] {
  const legs = coords.slice(1).map((to, i) => {
    const from = coords[i]!;
    const east = (to.longitude - from.longitude) * RAD * EARTH_RADIUS_M * Math.cos(from.latitude * RAD);
    const north = (to.latitude - from.latitude) * RAD * EARTH_RADIUS_M;
    return { from, to, metres: Math.hypot(east, north), bearing: (Math.atan2(east, north) / RAD + 360) % 360 };
  });
  const total = legs.reduce((sum, leg) => sum + leg.metres, 0);
  if (!(total > 0) || !(everyM > 0) || max < 1) return [];
  const count = Math.min(max, Math.max(1, Math.round(total / everyM)));
  const step = total / count;

  const arrows: ArrowPoint[] = [];
  let done = 0;
  for (const leg of legs) {
    while (arrows.length < count && leg.metres > 0 && (arrows.length + 0.5) * step <= done + leg.metres) {
      const t = ((arrows.length + 0.5) * step - done) / leg.metres;
      arrows.push({
        latitude: leg.from.latitude + t * (leg.to.latitude - leg.from.latitude),
        longitude: leg.from.longitude + t * (leg.to.longitude - leg.from.longitude),
        bearing: leg.bearing,
      });
    }
    done += leg.metres;
  }
  return arrows;
}
