import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { APAYAO_MUNICIPALITIES } from "./municipalities";
import { usersTable } from "./users";

/** The areas that can have a MOVE office number: the province first, then the towns in list order. */
export const OFFICE_PHONE_AREAS = ["province", ...APAYAO_MUNICIPALITIES] as const;

export type OfficePhoneArea = (typeof OFFICE_PHONE_AREAS)[number];

const areaList = sql.raw(OFFICE_PHONE_AREAS.map((area) => `'${area}'`).join(", "));

/**
 * The MOVE office number drivers call from the app: at most one for the
 * province and one for each town. No row means no number (an emptied number
 * deletes its row); a town without one uses the province's.
 *
 * `updated_by_area` is 'province' or the town of the admin who saved the
 * number, so the dashboard can still say "Changed by the Luna admin" after
 * `updated_by` was set to null with the account.
 */
export const officePhonesTable = pgTable(
  "office_phones",
  {
    area: text("area").primaryKey(),
    phone: text("phone").notNull(),
    updatedBy: uuid("updated_by").references(() => usersTable.id, { onDelete: "set null" }),
    updatedByArea: text("updated_by_area"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    areaCheck: check("office_phones_area_check", sql`${table.area} in (${areaList})`),
    updatedByAreaCheck: check(
      "office_phones_updated_by_area_check",
      sql`${table.updatedByArea} is null or ${table.updatedByArea} in (${areaList})`,
    ),
  }),
);

export type OfficePhone = typeof officePhonesTable.$inferSelect;
