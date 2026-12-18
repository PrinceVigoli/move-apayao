import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/**
 * Part 14: the municipalities of Apayao. Fixed list; the code is the display
 * name. Drivers pick one at sign-up (driver_profiles.municipality) and a
 * municipal admin is bound to one (users.municipality).
 */
export const APAYAO_MUNICIPALITIES = [
  "Calanasan",
  "Conner",
  "Flora",
  "Kabugao",
  "Luna",
  "Pudtol",
  "Santa Marcela",
] as const;

export type Municipality = (typeof APAYAO_MUNICIPALITIES)[number];

/** CHECK body: the column is null or one of the towns. */
export function municipalityCheck(column: AnyPgColumn): SQL {
  const list = APAYAO_MUNICIPALITIES.map((m) => `'${m}'`).join(", ");
  return sql`${column} is null or ${column} in (${sql.raw(list)})`;
}
