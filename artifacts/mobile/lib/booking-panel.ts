/**
 * Rules of the c-trike booking page that need no screen, so they are unit
 * tested with node:test.
 */
import type { PointField } from "./pickup-precision";

/**
 * Which place a tap on the map sets, and whether the green bar says so: only
 * while that place is missing or being changed.
 */
export function mapTap({
  chosen,
  typed,
  pickup,
  dropoff,
}: {
  /** The place that the page has chosen for the next tap. */
  chosen: PointField;
  /** The field that was tapped or typed in, until its place is set. */
  typed: PointField | null;
  /** The place is there. For the pickup also: the phone's position is about to fill it. */
  pickup: boolean;
  dropoff: boolean;
}): { sets: PointField; hint: boolean } {
  // The page chooses the pickup only when it is empty or being changed.
  if (chosen === "pickup") return { sets: "pickup", hint: true };
  if (!dropoff || typed === "dropoff") return { sets: "dropoff", hint: true };
  return pickup ? { sets: "dropoff", hint: false } : { sets: "pickup", hint: true };
}
