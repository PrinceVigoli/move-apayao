import { check, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { OFFICE_PHONE_AREAS, type OfficePhoneArea } from "./office-phones";
import { usersTable } from "./users";

/** Whom the office calls when a driver needs help. */
export const EMERGENCY_PHONE_KINDS = ["police", "rescue", "hospital"] as const;

export type EmergencyPhoneKind = (typeof EMERGENCY_PHONE_KINDS)[number];

const listOf = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * The numbers of the police, the rescue team and the hospital, shown on the
 * page of an SOS: at most one of each kind for the province and for each town.
 * No row means no number (an emptied number deletes its row); a town without
 * one shows the province's. 911 is not in here: it is always shown.
 *
 * `updated_by_area` works as in office_phones.
 */
export const emergencyPhonesTable = pgTable(
  "emergency_phones",
  {
    area: text("area").$type<OfficePhoneArea>().notNull(),
    kind: text("kind").$type<EmergencyPhoneKind>().notNull(),
    phone: text("phone").notNull(),
    updatedBy: uuid("updated_by").references(() => usersTable.id, { onDelete: "set null" }),
    updatedByArea: text("updated_by_area").$type<OfficePhoneArea>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ name: "emergency_phones_pk", columns: [table.area, table.kind] }),
    areaCheck: check("emergency_phones_area_check", sql`${table.area} in (${listOf(OFFICE_PHONE_AREAS)})`),
    kindCheck: check("emergency_phones_kind_check", sql`${table.kind} in (${listOf(EMERGENCY_PHONE_KINDS)})`),
    updatedByAreaCheck: check(
      "emergency_phones_updated_by_area_check",
      sql`${table.updatedByArea} is null or ${table.updatedByArea} in (${listOf(OFFICE_PHONE_AREAS)})`,
    ),
  }),
);

export type EmergencyPhone = typeof emergencyPhonesTable.$inferSelect;
