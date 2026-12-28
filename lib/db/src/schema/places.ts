import { sql } from "drizzle-orm";
import { boolean, check, geometry, pgTable, serial, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { APAYAO_MUNICIPALITIES } from "./municipalities";
import { usersTable } from "./users";

/** What a place is. The office picks one; people can search for it ("palengke"). */
export const PLACE_KINDS = [
  "barangay",
  "school",
  "health",
  "office",
  "church",
  "market",
  "store",
  "fuel",
  "terminal",
  "landmark",
  "other",
] as const;

export type PlaceKind = (typeof PLACE_KINDS)[number];

const listOf = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * Our own list of places for the c-trike search. It is asked first, Google only
 * when it has no answer. The first places come from OpenStreetMap (`osm_id`),
 * the rest from the office. A place is hidden, never deleted.
 *
 * The list is public under the Open Database License (/places/open-data), so
 * nothing copied from Google may get into it.
 */
export const placesTable = pgTable(
  "places",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    /**
     * The name as it is searched: placeKey in the API's place-match.ts. When its
     * words change, a migration must calculate these again. One per town: a
     * passenger can't tell two apart.
     */
    nameKey: text("name_key").notNull(),
    otherNames: text("other_names").array().notNull().default(sql`'{}'::text[]`),
    kind: text("kind").$type<PlaceKind>().notNull(),
    municipality: text("municipality").notNull(),
    /** x = longitude, y = latitude, as in trike_terminals. */
    position: geometry("position", { type: "point", mode: "xy", srid: 4326 }).notNull(),
    shown: boolean("shown").notNull().default(true),
    /** Like "node/198492716". Null for a place the office added. */
    osmId: text("osm_id"),
    updatedBy: uuid("updated_by").references(() => usersTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    nameUnique: unique("places_municipality_name_key_unique").on(table.municipality, table.nameKey),
    osmUnique: unique("places_osm_id_unique").on(table.osmId),
    kindCheck: check("places_kind_check", sql`${table.kind} in (${listOf(PLACE_KINDS)})`),
    municipalityCheck: check("places_municipality_check", sql`${table.municipality} in (${listOf(APAYAO_MUNICIPALITIES)})`),
  }),
);

export type Place = typeof placesTable.$inferSelect;
