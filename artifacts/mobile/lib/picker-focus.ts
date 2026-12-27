/**
 * What the map of "Where will you get on?" and "Where will you get off?"
 * shows. Pure, so it is tested step by step together with the camera rules of
 * lib/map-focus.ts.
 */
import type { LatLng, MapFocus } from "./map-focus";

/** Shows about 2 km around the dot, so the stops beside it are in view. */
const NEAR_ZOOM = 15;

export interface PickerFocusInput {
  /** They pressed the round button: when, and whether it was known then where they are. */
  askedForMe: { at: number; known: boolean } | null;
  user: LatLng | null;
  route: LatLng[];
  /** The place they tapped, or where they are. */
  place: LatLng | null;
  /** The spot on the route for that place. */
  dot: LatLng | null;
  /** Counts the taps; 0 is the place the page opened with. Null: the place is where they are. */
  tap: number | null;
  /** The dot is so far from the place that the way to it is shown. */
  walk: boolean;
  /** The page asks which way they are going. */
  question: boolean;
  /** Their answer. */
  way: number | null;
}

export function pickerFocus({
  askedForMe,
  user,
  route,
  place,
  dot,
  tap,
  walk,
  question,
  way,
}: PickerFocusInput): MapFocus | null {
  // Asked before it was known: the first dot is shown together with where they are, so that needs nothing more.
  // When a better position gives no dot, this comes late: polite, so a map they moved by then stays.
  if (askedForMe && user && (askedForMe.known || tap !== null || !dot)) {
    return { key: `asked:${askedForMe.at}`, type: "center", point: user, polite: !askedForMe.known, moving: user };
  }
  // An answer is not polite: they want to see the spot it gives, also after they moved the map.
  const polite = way === null;
  const near = place && { type: "fit" as const, points: dot ? [place, dot] : [place], maxZoom: NEAR_ZOOM };
  if (!near || !tap) {
    // One key for each answer: a better position can take the dot away for a moment, and that is no new answer.
    const key = `way-${way}`;
    return near && dot ? { ...near, key, polite, moving: near.points[0] } : { key, type: "fit", points: route, polite };
  }
  if (walk) return { ...near, key: `walk-${tap}-${way}` };
  // They are looking at the place they tapped: the map moves only when the spot for their answer is not in view.
  return question ? { ...near, key: `tap-${tap}`, polite, moving: dot ?? near.points[0], asked: (way ?? -1) + 1 } : null;
}
