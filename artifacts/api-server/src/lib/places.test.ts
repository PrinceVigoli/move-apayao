import assert from "node:assert/strict";
import { test } from "node:test";
import { PLACE_KINDS } from "@workspace/db/schema";
import type { AdminScope } from "./admin-scope";
import { OUTSIDE_APAYAO_MESSAGE } from "./charging-stations";
import { cleanPlace, nameTakenText, ownPlaceId, placesFile, placeSpot, placeView, searchRow, type StoredPlace } from "./places";

const PROVINCE: AdminScope = { kind: "province" };
const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };

const BODY = { name: "Turod", otherNames: [], kind: "barangay", municipality: "Luna", lat: 18.32412, lon: 121.37098, shown: true };
const clean = (change: Record<string, unknown> = {}, scope: AdminScope = PROVINCE) => cleanPlace({ ...BODY, ...change }, scope);
const saved = (change: Record<string, unknown>, scope?: AdminScope) => {
  const result = clean(change, scope);
  assert.ok(result.ok, JSON.stringify(result));
  return result.place;
};
const refused = (change: Record<string, unknown>, error: string) =>
  assert.deepEqual(clean(change), { ok: false, error }, JSON.stringify(change).slice(0, 80));

const ODD_NAME = `<b>Niña's "Store"</b>`;
const STORED: StoredPlace = {
  id: 12, name: ODD_NAME, otherNames: ["100% Pinoy"], kind: "store", municipality: "Luna",
  lat: 18.32412, lon: 121.37098, shown: true, osmId: "node/7", updatedAt: new Date("2026-12-28T01:02:03.000Z"),
};

test("a good form is kept as it is; what does not belong in it is dropped", () => {
  assert.deepEqual(clean({ id: 5, osmId: "node/1", nameKey: "x" }), { ok: true, place: BODY });
});

test("the name: single spaces, 2 to 100 letters, at least one letter or digit", () => {
  assert.equal(saved({ name: "  Luna \n  Public\tMarket " }).name, "Luna Public Market");
  for (const name of [ODD_NAME, "100% Pinoy", "Niño", "7-11", "ab", "a".repeat(100)]) assert.equal(saved({ name }).name, name);
  for (const name of ["", "  ", "a", " a ", "a".repeat(101), "!!!", "🙂🙂", undefined, null, 12, ["Luna"], {}]) {
    refused({ name }, "Enter a name of 2 to 100 letters.");
  }
});

test("signs that cannot be shown are refused, in every name: the database would not take some of them", () => {
  for (const sign of ["\u0000", "\u0007", "\u007f", "\u200b", "\u202e", "\ud800", "\u3164"]) {
    refused({ name: `Lu${sign}na` }, "The name has signs that cannot be shown.");
    refused({ otherNames: [`Lu${sign}na`] }, "The name has signs that cannot be shown.");
  }
});

test("other names: empty ones and doubles go, at most 10 stay, at most 100 letters each", () => {
  assert.deepEqual(saved({ otherNames: ["", "  ", "!", " Sitio   Turod ", "TUROD", "sitio túrod", "Brgy Uno", "Barangay Uno"] }).otherNames, ["Sitio Turod", "Brgy Uno"]);
  const ten = Array.from({ length: 10 }, (_, i) => `Name ${i}`);
  assert.deepEqual(saved({ otherNames: [...ten, "", "name 3", "Turod"] }).otherNames, ten, "counted after the doubles are gone");
  refused({ otherNames: [...ten, "One more"] }, "Enter at most 10 other names.");
  assert.deepEqual(saved({ otherNames: ["b".repeat(100)] }).otherNames, ["b".repeat(100)]);
  refused({ otherNames: ["b".repeat(101)] }, "Another name can have at most 100 letters.");
  // Not from our page. Taken as "none", a save would remove the names the place has.
  for (const otherNames of [undefined, null, "Sitio Turod", [1], [null]]) refused({ otherNames }, "Enter at most 10 other names.");
});

test("the kind is one of the list", () => {
  for (const kind of PLACE_KINDS) assert.equal(saved({ kind }).kind, kind);
  for (const kind of ["School", "", undefined, null, "constructor", ["school"]]) refused({ kind }, "Choose what kind of place it is.");
});

test("a provincial admin chooses the town, a municipal admin always gets their own", () => {
  assert.equal(saved({ municipality: "Santa Marcela" }).municipality, "Santa Marcela");
  for (const municipality of ["Tuguegarao", "luna", "", undefined, null]) refused({ municipality }, "Choose a town.");
  for (const municipality of ["Pudtol", "Tuguegarao", undefined]) assert.equal(saved({ municipality }, LUNA).municipality, "Luna");
});

test("the pin is there, inside Apayao, with 7 decimals", () => {
  const { lat, lon } = saved({ lat: 18.123456789, lon: 121.00000004 });
  assert.deepEqual([lat, lon], [18.1234568, 121]);
  for (const pin of [{ lat: undefined }, { lon: null }, { lat: "18.3" }, { lon: NaN }, { lat: Infinity }]) refused(pin, "Tap the map where the place is.");
  refused({ lat: 121.37098, lon: 18.32412 }, OUTSIDE_APAYAO_MESSAGE);
  refused({ lat: 14.6, lon: 121 }, OUTSIDE_APAYAO_MESSAGE);
});

test("shown is said, true or false", () => {
  assert.equal(saved({ shown: false }).shown, false);
  for (const shown of [undefined, null, "false", 0]) refused({ shown }, "Say if the place is shown in the app.");
});

test("no form at all is refused, not an error", () => {
  for (const body of [undefined, null, [], "Turod", 5]) assert.deepEqual(cleanPlace(body, LUNA), { ok: false, error: "Enter a name of 2 to 100 letters." });
});

test("a taken name: the sentence says so when the other place is hidden", () => {
  assert.equal(nameTakenText("Luna", false), "Luna already has a place with this name.");
  assert.equal(nameTakenText("Luna", true), "Luna already has a place with this name. It is hidden: show it again instead.");
});

test("the admin page gets the form, and if passengers can book there", () => {
  assert.deepEqual(placeView(STORED), {
    id: 12, name: ODD_NAME, otherNames: ["100% Pinoy"], kind: "store", municipality: "Luna",
    lat: 18.32412, lon: 121.37098, shown: true, inServiceArea: true, updatedAt: "2026-12-28T01:02:03.000Z",
  });
  assert.equal(placeView({ ...STORED, lat: 17.8 }).inServiceArea, false);
});

test("an id of ours is a number the table can hold; anything else after own: is no place", () => {
  assert.equal(ownPlaceId("own:12"), 12);
  assert.equal(ownPlaceId("own:2147483647"), 2147483647);
  for (const id of ["own:0", "own:-1", "own:1e3", "own:99999999999", "own:2147483648", "own:", "own:012", "own: 12", "own:1.5", "own:0x1", "own:12~Turod"]) {
    assert.equal(ownPlaceId(id), null, id);
  }
  for (const id of ["ChIJabc~Name", "12", "ChIJown:12", ""]) assert.equal(ownPlaceId(id), undefined, id);
});

test("the search names OpenStreetMap; the address, which a trip keeps, begins with the name and does not", () => {
  assert.deepEqual(searchRow(STORED), { placeId: "own:12", primary: ODD_NAME, secondary: "Luna · © OpenStreetMap" });
  assert.equal(ownPlaceId(searchRow(STORED).placeId), 12);
  assert.deepEqual(placeSpot(STORED), { lat: 18.32412, lon: 121.37098, address: `${ODD_NAME}, Luna, Apayao` });
});

test("the public file: licence, credit and changes at the top, then the places, longitude first", () => {
  const file = JSON.parse(JSON.stringify(placesFile([STORED, { ...STORED, id: 13, osmId: null }], new Date("2026-12-28T00:00:00.000Z"))));
  const { features, ...top } = file;
  assert.deepEqual(Object.keys(file), ["type", "title", "license", "attribution", "changes", "generatedAt", "features"]);
  assert.equal(top.type, "FeatureCollection");
  assert.match(top.license, /Open Database License.*https:\/\/opendatacommons\.org\/licenses\/odbl\/1-0\//);
  assert.match(top.attribution, /© OpenStreetMap contributors/);
  assert.ok(top.title && top.changes);
  assert.equal(top.generatedAt, "2026-12-28T00:00:00.000Z");
  assert.deepEqual(features[0], {
    type: "Feature",
    id: 12,
    geometry: { type: "Point", coordinates: [121.37098, 18.32412] },
    properties: { name: ODD_NAME, other_names: ["100% Pinoy"], kind: "store", town: "Luna", osm_id: "node/7" },
  });
  assert.equal(features[1].properties.osm_id, null);
});
