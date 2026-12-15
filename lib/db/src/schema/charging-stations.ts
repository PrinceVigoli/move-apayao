import {
  boolean,
  check,
  geometry,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * EV charging stations pinned by admins. `position` is a PostGIS point where
 * x is longitude and y is latitude. `serves` lists the service classes
 * (ejeep / ctrike / etrike) that may use the station.
 */
export const chargingStationsTable = pgTable(
  "charging_stations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    position: geometry("position", { type: "point", mode: "xy", srid: 4326 }).notNull(),
    serves: text("serves").array().notNull(),
    chargerType: text("charger_type"),
    spots: integer("spots"),
    openingHours: text("opening_hours"),
    contactName: text("contact_name"),
    contactPhone: text("contact_phone"),
    notes: text("notes"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    positionIdx: index("charging_stations_position_gist_idx").using("gist", table.position),
    servesCheck: check(
      "charging_stations_serves_check",
      sql`cardinality(${table.serves}) > 0 and ${table.serves} <@ array['ejeep', 'ctrike', 'etrike']::text[]`,
    ),
    spotsCheck: check(
      "charging_stations_spots_check",
      sql`${table.spots} is null or ${table.spots} > 0`,
    ),
  }),
);

export type ChargingStation = typeof chargingStationsTable.$inferSelect;
