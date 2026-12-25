/**
 * Names for places: a tapped spot, a search result, an address saved with a
 * trip. Pure, so it is unit tested with node:test.
 */

/** The parts of expo-location's reverse geocode that name a place. */
export interface GeocodeParts {
  name?: string | null;
  street?: string | null;
  district?: string | null;
  city?: string | null;
  subregion?: string | null;
}

export const PINNED_SPOT = "Pinned spot";
/** In the field while the name of a tapped spot is being looked up. */
export const LOCATING = "Locating…";
const MAX_PARTS = 3;

/** "8F5G+2X": Google's code for a spot without an address. */
const PLUS_CODE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}$/i;
const NUMBER = /^-?\d+\.\d+$/;
/** What Google calls a road without a name. */
const UNNAMED = /^unnamed road$/i;
const PROVINCE = /^apayao$/i;

/** One part without its plus code. */
function bare(part: string | null | undefined): string {
  const words = (part ?? "").trim().split(/\s+/);
  if (PLUS_CODE.test(words[0]!)) words.shift();
  return words.join(" ");
}

/** The parts without plus codes, unnamed roads, empty ones and repeats. */
function tidy(parts: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  return parts.flatMap((part) => {
    const text = bare(part);
    const key = text.toLowerCase();
    if (!text || UNNAMED.test(text) || seen.has(key)) return [];
    seen.add(key);
    return [text];
  });
}

/** A short name for a spot on the map. The town, when known, is always in it. */
export function placeLabel(place: GeocodeParts | null): string {
  if (!place) return PINNED_SPOT;
  const [town] = tidy([place.city, place.subregion]);
  const parts = tidy([place.name, place.street, place.district]).filter(
    (part) => part.toLowerCase() !== town?.toLowerCase(),
  );
  if (parts.length === 0) return town ? `${PINNED_SPOT} in ${town}` : PINNED_SPOT;
  return town ? [...parts.slice(0, MAX_PARTS - 1), town].join(", ") : parts.slice(0, MAX_PARTS).join(", ");
}

/**
 * A stored address without plus codes, unnamed roads or repeats. Older apps saved plain
 * coordinates when there was no name. Empty stays empty.
 */
export function cleanAddress(text: string | null | undefined): string {
  if (!text?.trim()) return "";
  const stored = text.split(",");
  const parts = tidy(stored);
  if (parts.every((part) => NUMBER.test(part))) return PINNED_SPOT;
  // "Unnamed Road, Luna": the town alone would name the whole town as the place. So does the town with the province.
  const first = stored.map(bare).find(Boolean) ?? "";
  const places = parts.length > 1 ? parts.filter((part) => !PROVINCE.test(part)) : parts;
  return places.length === 1 && UNNAMED.test(first) ? `${PINNED_SPOT} in ${places[0]}` : parts.join(", ");
}

/** The address sent with a booking. */
export function bookedAddress(label: string): string {
  return label === LOCATING ? PINNED_SPOT : cleanAddress(label);
}

/** What to say under the field when a finished search has no list to show. */
export function searchNote(
  result: { predictions: readonly unknown[]; unavailable: boolean } | null,
): string | null {
  if (!result || result.predictions.length > 0) return null;
  return result.unavailable
    ? "Search is not working right now. Tap the map instead."
    : "No place found. Tap the map instead.";
}
