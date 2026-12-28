import type { Municipality } from "@workspace/db";
import { haversineMeters } from "./trail-distance";

/** Farther than this a name helps nobody who looks for the driver. */
export const NEAR_PLACE_MAX_M = 5_000;

const DIRECTIONS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"] as const;
export type Direction = (typeof DIRECTIONS)[number];

type Spot = { lat: number; lon: number };

/** The way from one point to another in a word, each 45 degrees wide: "north" is from -22.5 to 22.5. */
function directionTo(from: Spot, to: Spot): Direction {
  const rad = Math.PI / 180;
  const dLon = (to.lon - from.lon) * rad;
  const degrees =
    Math.atan2(
      Math.sin(dLon) * Math.cos(to.lat * rad),
      Math.cos(from.lat * rad) * Math.sin(to.lat * rad) - Math.sin(from.lat * rad) * Math.cos(to.lat * rad) * Math.cos(dLon),
    ) / rad;
  return DIRECTIONS[Math.round((degrees + 360) / 45) % 8]!;
}

/** The nearest of our places and the way from it to the phone. Null when none is near. */
export function nearestPlace(
  places: readonly (Spot & { name: string; municipality: Municipality })[],
  at: Spot,
): { name: string; municipality: Municipality; distanceM: number; direction: Direction } | null {
  let nearest: (typeof places)[number] | null = null;
  let metres = Infinity;
  for (const place of places) {
    const distance = haversineMeters(place, at);
    if (distance < metres) [nearest, metres] = [place, distance];
  }
  const distanceM = Math.round(metres);
  if (!nearest || distanceM > NEAR_PLACE_MAX_M) return null;
  return { name: nearest.name, municipality: nearest.municipality, distanceM, direction: directionTo(nearest, at) };
}
