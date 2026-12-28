import type { PlaceKind } from "@workspace/db";

export interface OwnPlace {
  id: number;
  name: string;
  otherNames: string[];
  kind: PlaceKind;
  municipality: string;
}

export interface SearchablePlace<T extends OwnPlace> {
  place: T;
  key: string;
  nameWords: string[];
  allWords: string[];
}

/**
 * Short forms and local words people type here, and how the names have them.
 * The table keeps the key of each name (`places.name_key`): whoever changes a
 * word here must calculate the stored keys again in a migration.
 */
const WRITTEN_OUT = new Map([
  ["brgy", "barangay"],
  ["bgy", "barangay"],
  ["baranggay", "barangay"],
  ["sta", "santa"],
  ["sto", "santo"],
  ["st", "saint"],
  ["elem", "elementary"],
  ["natl", "national"],
  ["es", "elementary school"],
  ["ps", "primary school"],
  ["cs", "central school"],
  ["hs", "high school"],
  ["highschool", "high school"],
  ["nhs", "national high school"],
  ["rhu", "rural health unit"],
  ["bhs", "barangay health station"],
  ["inc", "iglesia ni cristo"],
  ["ospital", "hospital"],
  ["munisipyo", "municipal hall"],
  ["munisipio", "municipal hall"],
  ["kapitolyo", "capitol"],
  ["kapitolio", "capitol"],
  ["plasa", "plaza"],
  ["centro", "town center"],
]);

/** Words that fit every place of this kind. "Health center" is not one: a hospital is none. */
const KIND_WORDS: Readonly<Record<PlaceKind, string>> = {
  barangay: "barangay sitio",
  school: "school eskwelahan eskuelaan paaralan pagadalan",
  health: "",
  office: "office opisina",
  church: "church simbahan simbaan",
  market: "market palengke merkado tiendaan",
  store: "store tindahan shop",
  fuel: "gas gasoline station gasolinahan fuel",
  terminal: "terminal paradahan",
  landmark: "",
  other: "",
};

/** Left out when other words are there: "ospital ng luna", "Turod, Luna, Apayao". */
const SMALL_WORDS = new Set(["ng", "sa", "ti", "of", "in", "apayao"]);

/** Small letters without accents or signs: "Sta. Doña" is "sta", "dona", and "Rasgo's" is "rasgos". */
function wordsOf(text: string): string[] {
  return text.normalize("NFD").replace(/[\p{M}'’]/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** One form for all ways to write a name. Two places of a town with the same one can't be told apart. */
export function placeKey(name: string): string {
  return wordsOf(name).map((word) => WRITTEN_OUT.get(word) ?? word).join(" ");
}

/** The words of a text, long and short: a "National High School" is also an "nhs". */
function allForms(text: string): string[] {
  const words = [...wordsOf(text), ...placeKey(text).split(" ")];
  const shortForms = [...WRITTEN_OUT].filter(([, long]) => long.split(" ").every((word) => words.includes(word)));
  return [...words, ...shortForms.map(([short]) => short)];
}

export function prepareForSearch<T extends OwnPlace>(places: readonly T[]): SearchablePlace<T>[] {
  return places.map((place) => ({
    place,
    key: placeKey(place.name),
    nameWords: allForms(place.name),
    allWords: allForms([place.name, ...place.otherNames, place.municipality, KIND_WORDS[place.kind]].join(" ")),
  }));
}

/**
 * Finds places of our own list by what a passenger types: "brgy turod", "luna
 * nhs", "palengke pudtol". Every typed word must begin a word of the place: of
 * its name, another name of it, its town, or what it is. The best ones first:
 * names that begin with the typed text, then names with the most of its words.
 */
export function findOwnPlaces<T extends OwnPlace>(places: readonly SearchablePlace<T>[], typed: string, limit: number): T[] {
  const all = wordsOf(typed);
  const words = all.length > 1 ? all.filter((word) => !SMALL_WORDS.has(word)) : all;
  if (words.length === 0) return [];
  const starts = [words.join(" "), placeKey(typed)];
  const missing = (have: string[]) => words.filter((word) => !have.some((other) => other.startsWith(word))).length;
  return places
    .filter(({ allWords }) => missing(allWords) === 0)
    .map(({ place, key, nameWords }) => ({ place, order: starts.some((start) => key.startsWith(start)) ? -1 : missing(nameWords) }))
    .sort((a, b) => a.order - b.order || a.place.name.localeCompare(b.place.name) || a.place.municipality.localeCompare(b.place.municipality))
    .slice(0, limit)
    .map(({ place }) => place);
}
