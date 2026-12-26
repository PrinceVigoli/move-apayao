/**
 * The ready-made words of a rating. The apps show them as they are written
 * here, and older apps keep sending the ones they know, so words are only
 * ever added.
 */

/** What a passenger can say about a driver, on a trike trip or an e-jeep reservation. */
export const DRIVER_FEEDBACK_TAGS: ReadonlySet<string> = new Set([
  "Safe driving",
  "Polite",
  "Clean vehicle",
  "Easy pickup",
  "Good route",
  "Unsafe driving",
  "Asked for more than the fare",
  "Not polite",
  "Left me at the wrong place",
]);

/** What a driver can say about a passenger. */
export const PASSENGER_FEEDBACK_TAGS: ReadonlySet<string> = new Set([
  "Ready at pickup",
  "Polite",
  "Clear directions",
  "Late pickup",
  "Unsafe behavior",
]);

/** Words the office reads whatever the number of stars. */
export const COMPLAINT_TAGS: readonly string[] = [
  "Unsafe driving",
  "Asked for more than the fare",
  "Not polite",
  "Left me at the wrong place",
  "Unsafe behavior",
];
