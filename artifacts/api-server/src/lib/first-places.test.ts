import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { APAYAO_MUNICIPALITIES, PLACE_KINDS, type PlaceKind } from "@workspace/db/schema";
import { findOwnPlaces, placeKey, prepareForSearch } from "./place-match";
import { haversineKm } from "./service-area";

/** Migrations 0034 (the table) and 0035 (the first places of our own list), read as text. */
const migration = (name: string) =>
  readFileSync(new URL(`../../../../lib/db/drizzle/${name}.sql`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const file = migration("0035_first_places");

const TEXT = "'((?:[^']|'')*)'";
const ROW = new RegExp(
  `^\\(${TEXT}, ${TEXT}, ('\\{\\}'|ARRAY\\[.*\\]), ${TEXT}, ${TEXT}, ST_SetSRID\\(ST_MakePoint\\(([\\d.]+), ([\\d.]+)\\), 4326\\), (true|false), ${TEXT}\\),?$`,
);
const plain = (sql: string) => sql.replace(/''/g, "'");
const lines = file.split("\n").filter((line) => line.startsWith("("));
const places = lines.map((line) => {
  const found = line.match(ROW);
  assert.ok(found, line);
  const [, name, key, others, kind, town, lon, lat, shown, osmId] = found;
  return {
    name: plain(name!),
    key: plain(key!),
    otherNames: [...others!.slice(1).matchAll(new RegExp(TEXT, "g"))].map((m) => plain(m[1]!)),
    kind: kind!,
    town: town!,
    lat: Number(lat),
    lon: Number(lon),
    shown: shown === "true",
    osmId: osmId!,
  };
});

const twice = (values: string[]) => values.filter((value, i) => values.indexOf(value) !== i);

test("0035 has 185 places, each with the key the server gives its name, none twice", () => {
  assert.equal(places.length, 185);
  for (const place of places) assert.equal(place.key, placeKey(place.name), place.name);
  assert.deepEqual(twice(places.map((p) => `${p.town}: ${p.key}`)), []);
  assert.deepEqual(twice(places.map((p) => p.osmId)), []);
});

test("every place could also be saved on the Places page, and passengers can book there", () => {
  for (const { name, otherNames, kind, town, lat, lon, osmId } of places) {
    for (const text of [name, ...otherNames]) {
      assert.equal(text, text.replace(/\s+/g, " ").trim());
      assert.ok(text.length >= 2 && text.length <= 100, text);
    }
    assert.ok(otherNames.length <= 10, name);
    assert.ok((PLACE_KINDS as readonly string[]).includes(kind), `${name}: ${kind}`);
    assert.ok((APAYAO_MUNICIPALITIES as readonly string[]).includes(town), `${name}: ${town}`);
    assert.ok(haversineKm({ lat: 18.283, lon: 121.372 }, { lat, lon }) <= 20, name);
    assert.match(osmId, /^(node|way|relation)\/\d+$/);
  }
});

test("each place comes first when people type its name or another name of it, with or without the town", () => {
  const list = prepareForSearch(places.map((p, id) => ({ ...p, id, kind: p.kind as PlaceKind, municipality: p.town })));
  for (const { place } of list) {
    for (const name of [place.name, ...place.otherNames]) {
      assert.equal(findOwnPlaces(list, `${name}, ${place.town}`, 1)[0], place, `${name}, ${place.town}`);
      // Without the town, only places with the same name in other towns can be before it.
      const found = findOwnPlaces(list, name, 8);
      assert.ok(found.includes(place), name);
      for (const other of found.slice(0, found.indexOf(place))) {
        assert.ok([other.name, ...other.otherNames].map(placeKey).includes(placeKey(name)), `${name}: ${other.name}`);
      }
    }
  }
});

test("the four places nobody could confirm are hidden", () => {
  assert.deepEqual(places.filter((p) => !p.shown).map((p) => `${p.name}, ${p.town}`), [
    "Petron, Poblacion, Flora",
    "Shell, Tamalunog, Flora",
    "BGV Jr. Memorial Sports Center, Luna",
    "Calayucay Elementary School, Luna",
  ]);
});

test("0035 only adds places, says where they come from, and can run twice", () => {
  assert.match(file, /© OpenStreetMap contributors/);
  assert.match(file, /https:\/\/opendatacommons\.org\/licenses\/odbl\/1-0\//);
  const statements = file.split("\n").filter((line) => !line.startsWith("--") && !line.startsWith("(")).join("\n").trim();
  assert.equal(statements, `INSERT INTO "places" ("name", "name_key", "other_names", "kind", "municipality", "position", "shown", "osm_id") VALUES\nON CONFLICT DO NOTHING;`);
});

test("0034 only adds its own table, so the old server runs on the migrated database", () => {
  const statements = migration("0034_places").split("--> statement-breakpoint").map((statement) => statement.trim());
  assert.equal(statements.length, 2);
  for (const statement of statements) assert.match(statement, /^(CREATE TABLE|ALTER TABLE) "places" /);
});
