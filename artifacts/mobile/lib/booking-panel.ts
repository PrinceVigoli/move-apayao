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

/** Who has moved the list this short ago is still looking at it. */
const JUST_MOVED_MS = 3_000;

/**
 * The end of the price card can be under the edge of the list: a small phone,
 * large text, a notice. It comes into view when the price for two places is
 * there, once, and stays in view until the person moves the list.
 */
export function showPriceEnd(scrollToEnd: () => void) {
  let priced: string | null = null;
  let keep = false;
  let movedAt = -Infinity;
  return {
    /** The two places whose price is on the card; null while there is none. */
    price(places: string | null) {
      if (places === priced) return;
      priced = places;
      keep = places !== null && Date.now() - movedAt > JUST_MOVED_MS;
      if (keep) scrollToEnd();
    },
    /** The card got its height, or a notice came: the end is somewhere else. */
    resized() {
      if (keep) scrollToEnd();
    },
    moved() {
      movedAt = Date.now();
      keep = false;
    },
  };
}
