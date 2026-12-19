import {
  pgTable,
  serial,
  text,
  uuid,
  boolean,
  doublePrecision,
  timestamp,
  integer,
  check,
  date,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { municipalityCheck } from "./municipalities";

export const driverProfilesTable = pgTable(
  "driver_profiles",
  {
    id: serial("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .unique()
      .references(() => usersTable.id),
    vehicleType: text("vehicle_type").notNull().default("e-trike"), // e-trike, jeepney, etc.
    // Total passenger seats this vehicle can carry. Defaults are assigned at
    // registration based on vehicleType (see lib/vehicle-capacity.ts in the
    // API server) but can be overridden per-driver — e.g. two "jeepney"
    // drivers might run different-sized units.
    capacity: integer("capacity").notNull().default(4),
    // Which service this driver's vehicle belongs to: ejeep (fixed-loop
    // e-jeep), ctrike or etrike. Trike matching filters on this.
    serviceClass: text("service_class").notNull().default("etrike"),
    // Part 14: the town where the driver operates, chosen at sign-up. Null for
    // drivers who registered before it existed; they set it once in the app.
    // A municipal admin sees and acts only on drivers of their own town.
    // Account deletion keeps it: it is where the work happened, not personal
    // data, and town-scoped reports still need it.
    municipality: text("municipality"),
    licenseNumber: text("license_number"),
    plateNumber: text("plate_number"),
    vehicleColor: text("vehicle_color"),
    // Existing and seeded drivers remain approved by default. Public driver
    // applications explicitly set this to "pending" until an administrator
    // verifies their licence and vehicle details.
    approvalStatus: text("approval_status").notNull().default("approved"),
    // The latest administrative decision is kept on the profile for quick
    // support/reference. The immutable history lives in audit_logs.
    reviewReason: text("review_reason"),
    reviewedBy: uuid("reviewed_by").references(() => usersTable.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    // A shift is the driver's explicit intent to keep receiving work. It is
    // deliberately separate from isAvailable, which becomes false while a
    // ride is assigned and returns to true only if the shift is still active.
    isOnShift: boolean("is_on_shift").notNull().default(false),
    isAvailable: boolean("is_available").notNull().default(false),
    // Part 15 / C2: the Manila date of the pre-shift check a new driver app
    // went online with. Dispatch only offers work while it is today, so a
    // shift left on since yesterday needs a new check. Null for a shift
    // started by an old build (no X-Move-App), which is never cut off.
    // Written only by startDriverShift (rule 12).
    shiftCheckDate: date("shift_check_date", { mode: "string" }),
    // Part 13 / C3: when the current shift started (the driver went online).
    // Set once by startDriverShift (a restore or double tap keeps it) and
    // cleared by endDriverShift; nothing else writes it (rule 12).
    shiftStartedAt: timestamp("shift_started_at", { withTimezone: true }),
    // Wellness statistics: when the driver's working day started, i.e. their
    // first going-online of the Manila day. Unlike shift_started_at it is kept
    // through breaks (going offline and online again the same day) and reset
    // only by the first going-online of a new Manila day; going offline never
    // clears it. Ingest uses it for wellness_summaries.workday_hour. Written
    // only by startDriverShift (rule 12).
    workdayStartedAt: timestamp("workday_started_at", { withTimezone: true }),
    currentLat: doublePrecision("current_lat"),
    currentLon: doublePrecision("current_lon"),
    lastLocationAt: timestamp("last_location_at", { withTimezone: true }),
    rating: doublePrecision("rating").notNull().default(0),
    totalTrips: integer("total_trips").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    municipalityIdx: index("driver_profiles_municipality_idx").on(table.municipality),
    municipalityCheck: check("driver_profiles_municipality_check", municipalityCheck(table.municipality)),
    capacityPositiveCheck: check(
      "driver_profiles_capacity_positive_check",
      sql`${table.capacity} > 0`,
    ),
    serviceClassCheck: check(
      "driver_profiles_service_class_check",
      sql`${table.serviceClass} in ('ejeep', 'ctrike', 'etrike')`,
    ),
    approvalStatusCheck: check(
      "driver_profiles_approval_status_check",
      sql`${table.approvalStatus} in ('pending', 'approved', 'rejected', 'revoked')`,
    ),
    locationBoundsCheck: check(
      "driver_profiles_location_bounds_check",
      sql`(${table.currentLat} is null and ${table.currentLon} is null) or (${table.currentLat} between -90 and 90 and ${table.currentLon} between -180 and 180)`,
    ),
    ratingRangeCheck: check(
      "driver_profiles_rating_range_check",
      sql`${table.rating} between 0 and 5`,
    ),
    totalTripsNonnegativeCheck: check(
      "driver_profiles_total_trips_nonnegative_check",
      sql`${table.totalTrips} >= 0`,
    ),
  }),
);

export const insertDriverProfileSchema = createInsertSchema(driverProfilesTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertDriverProfile = z.infer<typeof insertDriverProfileSchema>;
export type DriverProfile = typeof driverProfilesTable.$inferSelect;
