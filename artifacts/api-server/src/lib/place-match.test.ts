import assert from "node:assert/strict";
import { test } from "node:test";
import { findOwnPlaces, placeKey, prepareForSearch, type OwnPlace } from "./place-match";

const place = (id: number, name: string, kind: OwnPlace["kind"], municipality: string, otherNames: string[] = []): OwnPlace =>
  ({ id, name, kind, municipality, otherNames });

const LIST = prepareForSearch([
  place(1, "Turod", "barangay", "Luna"),
  place(2, "Luna National High School", "school", "Luna"),
  place(3, "Luna Central School", "school", "Luna"),
  place(4, "Luna Municipal Hall", "office", "Luna", ["Munisipyo"]),
  place(5, "Doña Loreta Elementary School", "school", "Pudtol"),
  place(6, "Pudtol Public Market", "market", "Pudtol"),
  place(7, "St. Joseph Parish Church", "church", "Flora"),
  place(8, "Saint Joseph School of Flora", "school", "Flora"),
  place(9, "San Mariano", "barangay", "Pudtol"),
  place(10, "San Mariano", "barangay", "Santa Marcela"),
  place(11, "Santa Marcela District Hospital", "health", "Santa Marcela", ["Sta. Marcela Emergency Hospital"]),
  place(12, "Iglesia ni Cristo, Flora", "church", "Flora"),
  place(13, "Esperanza Store", "store", "Flora"),
  place(14, "Barocboc", "barangay", "Santa Marcela"),
]);
const ids = (typed: string, limit = 8) => findOwnPlaces(LIST, typed, limit).map((p) => p.id);

test("every typed word begins a word of the place, in any order", () => {
  assert.deepEqual(ids("tur"), [1]);
  assert.deepEqual(ids("school central"), [3]);
  assert.deepEqual(ids("luna cen"), [3]);
  assert.deepEqual(ids("luna market"), [], "both words must fit");
  assert.deepEqual(ids("urod"), [], "only the beginning of a word counts");
});

test("a short form finds the long one, and the other way round", () => {
  assert.deepEqual(ids("luna nhs"), [2]);
  assert.deepEqual(ids("doña loreta es"), [5]);
  assert.deepEqual(ids("saint joseph"), [8, 7]);
  assert.deepEqual(ids("st joseph"), [8, 7]);
  assert.deepEqual(ids("sta marcela hosp"), [11]);
  assert.deepEqual(ids("santa marcela emergency"), [11], "also in another name of the place");
  assert.deepEqual(ids("INC flora"), [12]);
  assert.deepEqual(ids("brgy turod"), [1]);
  assert.deepEqual(ids("barangay san mariano"), [9, 10]);
});

test("a short form can also be the beginning of a word", () => {
  assert.deepEqual(ids("es").slice(0, 1), [13], "Esperanza Store, before the elementary schools");
  assert.ok(ids("es").includes(5));
});

test("people also type what a place is, in Filipino and Ilocano", () => {
  assert.deepEqual(ids("palengke"), [6], "not the small stores");
  assert.deepEqual(ids("tindahan"), [13]);
  assert.deepEqual(ids("tiendaan pudtol"), [6]);
  assert.deepEqual(ids("simbahan"), [12, 7]);
  assert.deepEqual(ids("eskwelahan pudtol"), [5]);
  assert.deepEqual(ids("ospital"), [11]);
  assert.deepEqual(ids("munisipyo"), [4]);
});

test("a word that does not fit every place of a kind finds none, so that Google is asked", () => {
  assert.deepEqual(ids("health center"), [], "a hospital is none");
  assert.deepEqual(ids("chapel flora"), []);
});

test("small words and the province are left out", () => {
  assert.deepEqual(ids("Luna, Apayao"), ids("luna"));
  assert.deepEqual(ids("sa may turod"), [1]);
  assert.deepEqual(ids("to turod"), [1]);
  assert.deepEqual(ids("San Mariano, S"), [10, 9]);
  assert.deepEqual(ids("simbahan ng flora"), [12, 7]);
});

test("accents, signs and capital letters don't matter", () => {
  assert.deepEqual(ids("DONA  LORETA"), [5]);
  assert.deepEqual(ids("st.joseph parish"), [7]);
  assert.deepEqual(ids("  luna,  national "), [2]);
});

test("the place that begins with the words comes first, then the name, then the rest", () => {
  // "Luna ..." by name; "Turod" only because it lies in Luna.
  assert.deepEqual(ids("luna"), [3, 4, 2, 1]);
  assert.deepEqual(ids("san"), [9, 10, 11, 14]);
  assert.deepEqual(ids("brgy san"), [9, 10, 14], "Barocboc only because of its town, Santa Marcela");
});

test("exactly this name comes first, then exactly this other name, with or without the town", () => {
  const list = prepareForSearch([
    place(1, "Mayor Ricardo de San Jose High School", "school", "Flora"),
    place(2, "San Jose", "barangay", "Flora"),
    place(3, "Santa Marcela Central School", "school", "Santa Marcela"),
    place(4, "Marcela", "barangay", "Santa Marcela"),
    place(5, "Consuelo Barangay Hall", "office", "Santa Marcela"),
    place(6, "Santa Marcela Old Town Hall", "office", "Santa Marcela"),
    place(7, "Santa Marcela Municipal Hall", "office", "Santa Marcela", ["Santa Marcela Town Hall"]),
    place(8, "Flora (town center)", "landmark", "Flora", ["Poblacion"]),
    place(9, "Poblacion", "barangay", "Pudtol"),
  ]);
  const first = (typed: string) => findOwnPlaces(list, typed, 1)[0]?.id;
  for (const typed of ["San Jose, Flora", "san jose flora apayao", "Flora, San Jose", "sa may san jose"]) assert.equal(first(typed), 2, typed);
  for (const typed of ["Marcela, Sta. Marcela, Apayao", "sta marcela marcela", "brgy marcela"]) assert.equal(first(typed), 4, typed);
  for (const typed of ["sta marcela town hall", "Santa Marcela Town Hall, Santa Marcela"]) assert.equal(first(typed), 7, typed);
  assert.equal(first("poblacion"), 9);
  assert.equal(first("sa may"), 1, "on the way to \"sa may san jose\" Google is not asked");
});

test("a small word that belongs to a name is not left out, or a wrong shop keeps Google away", () => {
  const list = prepareForSearch([place(1, "Rasgo's Store", "store", "Santa Marcela"), place(2, "Track & Field Oval", "landmark", "Flora")]);
  for (const typed of ["R and R Store", "R & R Store", "May Store"]) assert.deepEqual(findOwnPlaces(list, typed, 8), [], typed);
  assert.deepEqual(findOwnPlaces(list, "track and field", 8).map((p) => p.id), [2]);
});

test("the central school is the elementary school of the town", () => {
  assert.deepEqual(ids("luna elementary school"), [3]);
});

test("a firm with Inc. in its name is not the Iglesia ni Cristo", () => {
  const list = prepareForSearch([place(1, "Farmers Supply Inc.", "store", "Luna"), place(2, "Iglesia ni Cristo, Flora", "church", "Flora")]);
  assert.deepEqual(findOwnPlaces(list, "iglesia ni cristo luna", 8), [], "so Google is asked");
  assert.deepEqual(findOwnPlaces(list, "inc flora", 8).map((p) => p.id), [2]);
  const more = prepareForSearch([...list.map((p) => p.place), place(3, "INC Luna", "church", "Luna")]);
  assert.deepEqual(findOwnPlaces(more, "Iglesia ni Cristo, Luna", 8).map((p) => p.id), [3], "a church the office calls INC is one");
});

test("no more places than asked for, and none for nothing", () => {
  assert.deepEqual(ids("luna", 2), [3, 4]);
  assert.deepEqual(ids("luna", 0), []);
  assert.deepEqual(ids(""), []);
  assert.deepEqual(ids(" .,- "), []);
  assert.deepEqual(ids("constructor"), [], "a word every JavaScript object knows");
});

test("two names are the same place name when they are searched the same way", () => {
  assert.equal(placeKey("Sta. Marcela  Central School"), placeKey("santa marcela central school"));
  assert.equal(placeKey("Doña Loreta"), placeKey("DONA LORETA"));
  assert.equal(placeKey("Luna NHS"), placeKey("Luna National High School"));
  assert.notEqual(placeKey("Petron, Poblacion"), placeKey("Petron"));
  assert.equal(placeKey(" ., "), "");
});
