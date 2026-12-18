import { check, date, index, jsonb, pgTable, serial, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";

/**
 * Environmental conversion factor sets (Part 12). Versioned by
 * `effective_from` (a Manila date, unique): a day uses the set with the
 * latest `effective_from` on or before it, so a past period keeps the
 * factors that applied then. Sets are never edited; a new one is added.
 *
 * `factors` shape (every number nullable until the project enters it):
 *   { classes: { ejeep|ctrike|etrike: { kwhPerKm, baselineFuel, baselineLitresPerKm } },
 *     fuelEmissionKgPerLitre: { gasoline, diesel }, gridEmissionKgPerKwh }
 *
 * `created_by` is null only for the migration's seed row. Only staff create
 * sets and staff accounts are never deleted, so account deletion leaves
 * these rows alone (rule 23); the FK is never CASCADE (C17).
 */
export const environmentalFactorSetsTable = pgTable(
  "environmental_factor_sets",
  {
    id: serial("id").primaryKey(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull().unique(),
    sourceNote: text("source_note").notNull(),
    createdBy: uuid("created_by").references(() => usersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    factors: jsonb("factors").notNull(),
  },
  (table) => [
    index("environmental_factor_sets_created_by_idx").on(table.createdBy),
    check("environmental_factor_sets_source_note_check", sql`char_length(btrim(${table.sourceNote})) between 1 and 2000`),
    check("environmental_factor_sets_factors_check", sql`jsonb_typeof(${table.factors}) = 'object'`),
  ],
);

export type EnvironmentalFactorSet = typeof environmentalFactorSetsTable.$inferSelect;
