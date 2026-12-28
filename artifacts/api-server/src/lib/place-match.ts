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
  otherKeys: string[];
  town: string;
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
  ["ospital", "hospital"],
  ["munisipyo", "municipal hall"],
  ["munisipio", "municipal hall"],
  ["kapitolyo", "capitol"],
  ["kapitolio", "capitol"],
  ["plasa", "plaza"],
  ["centro", "town center"],
]);

/** Finds "Iglesia ni Cristo", but is never written out: it is also the end of "Farmers Supply Inc.". */
const INC: [string, string] = ["inc", "iglesia ni cristo"];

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

/** Left out when other words are there: "ospital ng luna", "to turod", "Turod, Luna, Apayao". */
const SMALL_WORDS = new Set(["ng", "sa", "ti", "of", "in", "to", "apayao"]);

/** Small letters without accents or signs: "Sta. Doña" is "sta", "dona", "Rasgo's" is "rasgos", and "&" is "and". */
function wordsOf(text: string): string[] {
  return text.replace(/&/g, " and ").normalize("NFD").replace(/[\p{M}'’]/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** One form for all ways to write a name. Two places of a town with the same one can't be told apart. */
export function placeKey(name: string): string {
  return wordsOf(name).map((word) => WRITTEN_OUT.get(word) ?? word).join(" ");
}

/** The words of a text, long and short: a "National High School" is also an "nhs". */
function allForms(text: string): string[] {
  const words = [...wordsOf(text), ...placeKey(text).split(" ")];
  // The central school is the elementary school of the town.
  if (words.includes("central") && words.includes("school")) words.push("elementary");
  // A church the office calls "INC Luna".
  if (words.includes("inc") && words.includes("church")) words.push("iglesia", "ni", "cristo");
  const shortForms = [...WRITTEN_OUT, INC].filter(([, long]) => long.split(" ").every((word) => words.includes(word)));
  return [...words, ...shortForms.map(([short]) => short)];
}

export function prepareForSearch<T extends OwnPlace>(places: readonly T[]): SearchablePlace<T>[] {
  return places.map((place) => ({
    place,
    key: placeKey(place.name),
    otherKeys: place.otherNames.map(placeKey),
    town: placeKey(place.municipality),
    nameWords: allForms(place.name),
    allWords: allForms([place.name, ...place.otherNames, place.municipality, KIND_WORDS[place.kind]].join(" ")),
  }));
}

/**
 * Finds places of our own list by what a passenger types: "brgy turod", "luna
 * nhs", "palengke pudtol". Every typed word must begin a word of the place: of
 * its name, another name of it, its town, or what it is. The best ones first:
 * exactly this name, then exactly this other name, both with the town before or
 * after it or without, then names that begin with the typed text, then names
 * with the most of its words.
 */
export function findOwnPlaces<T extends OwnPlace>(places: readonly SearchablePlace<T>[], typed: string, limit: number): T[] {
  const all = wordsOf(typed);
  // "sa may turod" is "near turod". Elsewhere "may" is the beginning of "mayor".
  const kept = all.filter((word, i) => !SMALL_WORDS.has(word) && !(word === "may" && all[i - 1] === "sa"));
  const words = kept.length > 0 ? kept : all;
  if (words.length === 0) return [];
  const written = placeKey(words.join(" "));
  // No name of a barangay has the word, but people type it: "brgy marcela".
  const texts = [words.join(" "), written, written.replace(/^barangay /, ""), placeKey(typed)];
  const missing = (have: string[]) => words.filter((word) => !have.some((other) => other.startsWith(word))).length;
  const order = ({ key, otherKeys, town, nameWords }: SearchablePlace<T>) => {
    const isTyped = (name: string) => [name, `${name} ${town}`, `${town} ${name}`].some((form) => texts.includes(form));
    if (isTyped(key)) return -3;
    if (otherKeys.some(isTyped)) return -2;
    return texts.some((text) => `${key} ${town}`.startsWith(text)) ? -1 : missing(nameWords);
  };
  return places
    .filter(({ allWords }) => missing(allWords) === 0)
    .map((found) => ({ place: found.place, order: order(found) }))
    .sort((a, b) => a.order - b.order || a.place.name.localeCompare(b.place.name) || a.place.municipality.localeCompare(b.place.municipality))
    .slice(0, limit)
    .map(({ place }) => place);
}
