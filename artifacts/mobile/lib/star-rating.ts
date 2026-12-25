const WORDS = ["", "Poor", "Fair", "Good", "Very good", "Excellent"];

export const STAR_NEEDED = "Please tap a star from 1 to 5.";

/** The line under the stars. `missing`: "Submit rating" was tapped without a star. */
export function starLine(value: number, missing: boolean): { text: string; tone: "primary" | "destructive" | "muted" } {
  if (value > 0) return { text: `${value} out of 5 · ${WORDS[value]}`, tone: "primary" };
  return missing ? { text: STAR_NEEDED, tone: "destructive" } : { text: "Tap a star to rate", tone: "muted" };
}

/**
 * Where to scroll so that the part of a page from `top` to `bottom` is in view,
 * or null when it is. `visible` is the height that is on the screen.
 */
export function offsetToShow(place: { offset: number; visible: number; top: number; bottom: number }): number | null {
  if (place.top >= place.offset && place.bottom <= place.offset + place.visible) return null;
  return Math.max(0, place.top - 16);
}
