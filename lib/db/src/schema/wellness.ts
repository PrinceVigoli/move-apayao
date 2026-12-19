import {
  bigserial,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";

/**
 * System-wide settings, one row per key. Part 13 adds the key
 * `wellness_monitoring_enabled` (jsonb true/false), toggled by a superadmin.
 * A missing row means the default, which for wellness is OFF: the migration
 * inserts no row.
 *
 * `updated_by` is a staff account (staff are outside consumer account
 * deletion); it is SET NULL if a user row is ever hard-deleted.
 */
export const systemSettingsTable = pgTable("system_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").references(() => usersTable.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Part 13: an e-jeep driver's explicit, versioned consent to share wellness
 * summaries. Withdrawing sets `withdrawn_at` (the row stays, so a later
 * re-consent is an update), revokes the watch and deletes the summaries, all
 * in one transaction that locks this row (A16).
 *
 * Account deletion (rule 23) deletes the row: the consent and withdrawal
 * events are in the audit log.
 */
export const wellnessConsentsTable = pgTable(
  "wellness_consents",
  {
    driverId: uuid("driver_id")
      .primaryKey()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    consentedAt: timestamp("consented_at", { withTimezone: true }).notNull(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    consentVersion: text("consent_version").notNull(),
  },
  (table) => ({
    versionCheck: check("wellness_consents_version_check", sql`${table.consentVersion} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
  }),
);

/**
 * Part 13: a linked watch. Only the SHA-256 hex of its device token is
 * stored (the lib/device-auth.ts pattern). One active device per driver is
 * the partial unique index `wellness_devices_one_active` (A16, rule 3);
 * issuing a new device revokes the old one first.
 *
 * Account deletion (rule 23) deletes the driver's devices.
 */
export const wellnessDevicesTable = pgTable(
  "wellness_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    driverId: uuid("driver_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => ({
    tokenHashUnique: uniqueIndex("wellness_devices_token_hash_idx").on(table.tokenHash),
    oneActive: uniqueIndex("wellness_devices_one_active")
      .on(table.driverId)
      .where(sql`${table.revokedAt} is null`),
    driverIdx: index("wellness_devices_driver_id_idx").on(table.driverId),
    tokenHashCheck: check("wellness_devices_token_hash_check", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
  }),
);

/**
 * Part 13: watch pairing ("Linking the watch"). The watch creates a pairing
 * and shows its 6-character code; the driver types the code into the app,
 * which links the pairing to them; the watch then polls with its poll secret
 * and receives its device token exactly once.
 *
 * Neither the code nor the poll secret is stored: only their SHA-256 hex
 * (`code_hash`, `poll_secret_hash`). `expires_at` is created_at + 10 min;
 * the daily cleanup deletes expired pairings.
 *
 * Account deletion (rule 23) deletes the driver's pairings.
 */
export const wellnessPairingsTable = pgTable(
  "wellness_pairings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    codeHash: text("code_hash").notNull(),
    pollSecretHash: text("poll_secret_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    driverId: uuid("driver_id").references(() => usersTable.id, { onDelete: "cascade" }),
    linkedAt: timestamp("linked_at", { withTimezone: true }),
    deviceId: uuid("device_id").references(() => wellnessDevicesTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    codeHashUnique: uniqueIndex("wellness_pairings_code_hash_idx").on(table.codeHash),
    driverIdx: index("wellness_pairings_driver_id_idx").on(table.driverId),
    expiresIdx: index("wellness_pairings_expires_at_idx").on(table.expiresAt),
    codeHashCheck: check("wellness_pairings_code_hash_check", sql`${table.codeHash} ~ '^[0-9a-f]{64}$'`),
    pollSecretHashCheck: check("wellness_pairings_poll_secret_hash_check", sql`${table.pollSecretHash} ~ '^[0-9a-f]{64}$'`),
    expiryCheck: check("wellness_pairings_expiry_check", sql`${table.expiresAt} > ${table.createdAt}`),
    linkedCheck: check(
      "wellness_pairings_linked_check",
      sql`(${table.driverId} is null) = (${table.linkedAt} is null) and (${table.deviceId} is null or ${table.driverId} is not null)`,
    ),
  }),
);

/**
 * Part 13: one heart-rate summary from the watch (a window of at most 10
 * minutes, normally 5). The CHECKs repeat the plausibility rules, so no
 * writer can store an implausible row. Unique (driver, window_start) makes a
 * resent summary a no-op.
 *
 * Retention: deleted 30 days after `received_at` (daily cleanup), on consent
 * withdrawal, and on account deletion (rule 23). Never exported.
 */
export const wellnessSummariesTable = pgTable(
  "wellness_summaries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    driverId: uuid("driver_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").references(() => wellnessDevicesTable.id, { onDelete: "set null" }),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    windowEnd: timestamp("window_end", { withTimezone: true }).notNull(),
    avgBpm: doublePrecision("avg_bpm").notNull(),
    minBpm: doublePrecision("min_bpm").notNull(),
    maxBpm: doublePrecision("max_bpm").notNull(),
    sampleCount: integer("sample_count").notNull(),
    /**
     * Wellness statistics: the hour of the driver's working day the window
     * starts in, 1–6 (6 = "6th and later"), from
     * `driver_profiles.workday_started_at` at ingest (`workdayHour` in the API
     * server's lib/wellness.ts). Null when the start is unknown or after the
     * window. Deleted with the row.
     */
    workdayHour: smallint("workday_hour"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    driverWindowUnique: uniqueIndex("wellness_summaries_driver_window_idx").on(table.driverId, table.windowStart),
    receivedIdx: index("wellness_summaries_received_at_idx").on(table.receivedAt),
    bpmCheck: check(
      "wellness_summaries_bpm_check",
      sql`${table.minBpm} >= 30 and ${table.maxBpm} <= 220 and ${table.minBpm} <= ${table.avgBpm} and ${table.avgBpm} <= ${table.maxBpm}`,
    ),
    windowCheck: check(
      "wellness_summaries_window_check",
      sql`${table.windowEnd} > ${table.windowStart} and ${table.windowEnd} - ${table.windowStart} <= interval '10 minutes'`,
    ),
    sampleCountCheck: check("wellness_summaries_sample_count_check", sql`${table.sampleCount} > 0`),
    workdayHourCheck: check("wellness_summaries_workday_hour_check", sql`${table.workdayHour} between 1 and 6`),
  }),
);

/**
 * Anonymous wellness statistics for the project's DOST reporting (spec
 * 2026-12-18-wellness-statistics-design): one row per Manila month and cell
 * (a time-of-day band or an hour of the working day), holding only the sums
 * of its kept day-cells. A day-cell is kept only if at least 3 drivers each
 * contributed 30 minutes to it (the API server's lib/wellness-stats.ts).
 *
 * No identifier of any kind: no driver, device, name, hashed ID, reading or
 * write timestamp, or per-day figure. Kept indefinitely: retention and consent
 * withdrawal do not touch it. Written only by the nightly statistics step
 * (lib/wellness-stats-db.ts), which runs before the retention purge.
 */
export const wellnessStatsMonthlyTable = pgTable(
  "wellness_stats_monthly",
  {
    /** `YYYY-MM`, Manila. */
    month: text("month").notNull(),
    dimension: text("dimension").notNull(),
    cell: text("cell").notNull(),
    keptDays: integer("kept_days").notNull(),
    windowCount: integer("window_count").notNull(),
    coveredSeconds: integer("covered_seconds").notNull(),
    sumAvg: doublePrecision("sum_avg").notNull(),
    sumAvgSq: doublePrecision("sum_avg_sq").notNull(),
    highCount: integer("high_count").notNull(),
    /** Window counts by average bpm: STATS_HIST_BUCKETS buckets of 10 bpm from 30. */
    histogram: integer("histogram").array().notNull(),
    // No updated_at: the time of the last write would date the last kept day
    // (about two days after it), so a single-day figure could be traced to
    // the drivers on duty that day.
  },
  (table) => ({
    pk: primaryKey({ columns: [table.month, table.dimension, table.cell] }),
    dimensionCheck: check("wellness_stats_monthly_dimension_check", sql`${table.dimension} in ('time_of_day','workday_hour')`),
  }),
);

/**
 * One row per Manila day the statistics step has processed, kept or not, so
 * each day is aggregated exactly once: the row is inserted first, in the
 * same transaction as that day's month-row updates.
 */
export const wellnessStatsDaysTable = pgTable("wellness_stats_days", {
  manilaDate: date("manila_date", { mode: "string" }).primaryKey(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
});

export type SystemSetting = typeof systemSettingsTable.$inferSelect;
export type WellnessConsent = typeof wellnessConsentsTable.$inferSelect;
export type WellnessDevice = typeof wellnessDevicesTable.$inferSelect;
export type WellnessPairing = typeof wellnessPairingsTable.$inferSelect;
export type WellnessSummary = typeof wellnessSummariesTable.$inferSelect;
export type WellnessStatsMonthly = typeof wellnessStatsMonthlyTable.$inferSelect;
