/**
 * The words to tap under the stars, for the rating page and the rating sheet
 * of a ride. The server knows this list too: a word it does not know makes it
 * refuse the rating.
 */
const MORE_THAN_THE_FARE = "Asked for more than the fare";
const WRONG = [MORE_THAN_THE_FARE, "Unsafe driving", "Not polite", "Left me at the wrong place"];
const GOOD = ["Safe driving", "Polite", "Clean vehicle", "Easy pickup", "Good route"];

/** Null before a star is chosen. The app does not know the fare of an e-jeep, so it does not ask about it. */
export function ratingWords(stars: number, ejeep = false): { heading: string; words: string[] } | null {
  if (stars < 1) return null;
  if (stars > 3) return { heading: "What was good?", words: GOOD };
  return { heading: "What went wrong?", words: ejeep ? WRONG.filter((word) => word !== MORE_THAN_THE_FARE) : WRONG };
}

/** The chosen words without those that are gone after a tap on other stars. */
export function stillShown(chosen: string[], stars: number, ejeep = false): string[] {
  const words = ratingWords(stars, ejeep)?.words;
  return chosen.filter((word) => words?.includes(word));
}
