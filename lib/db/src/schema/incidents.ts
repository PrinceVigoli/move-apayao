import {
  pgTable,
  serial,
  bigserial,
  text,
  uuid,
  boolean,
  check,
  doublePrecision,
  timestamp,
  index,
  integer,
  bigint,
  point,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { tripsTable } from "./trips";
import { tripMessagesTable } from "./trip-chat";
import { fixedLoopRunsTable } from "./fixed-loop";

/** How an SOS ended, as the office writes it down when it closes one. */
export const SOS_CLOSING_RESULTS = ["help_came", "driver_safe", "false_alarm", "other"] as const;
export type SosClosingResult = (typeof SOS_CLOSING_RESULTS)[number];
export const SOS_CLOSING_NOTE_MAX = 300;

const closingResultList = sql.raw(SOS_CLOSING_RESULTS.map((result) => `'${result}'`).join(", "));

export const incidentReportsTable = pgTable(
  "incident_reports",
  {
    id: serial("id").primaryKey(),
    reporterId: uuid("reporter_id")
      .notNull()
      .references(() => usersTable.id),
    tripId: integer("trip_id").references(() => tripsTable.id),
    // Part 26: the reported chat message of a `chat_report`. While the report
    // is open the retention sweeper keeps the trip's chat; once it is closed
    // the message may be swept and this link goes null.
    tripMessageId: bigint("trip_message_id", { mode: "number" }).references(() => tripMessagesTable.id, {
      onDelete: "set null",
    }),
    type: text("type").notNull(), // accident | flood | fleet_issue | safety_report | chat_report | sos
    // Part 17: null only for an SOS raised with no position at all (no fix
    // sent and none on the driver profile); the CHECK below holds that. For
    // an SOS this is the latest position, refreshed by the live trail.
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    severity: text("severity").notNull(), // low | medium | high | critical
    description: text("description"),
    photoUrl: text("photo_url"),
    status: text("status").notNull().default("open"), // open | reviewing | resolved
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => usersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // --- Part 17 driver SOS (null / false for every other type) ---
    // The e-jeep run the driver was on when the SOS was raised (the trip
    // goes in trip_id).
    fixedLoopRunId: integer("fixed_loop_run_id").references(() => fixedLoopRunsTable.id, { onDelete: "set null" }),
    vehiclePlate: text("vehicle_plate"),
    // Capture time of lat/lon. Only a newer capture moves them (A9).
    lastLocationAt: timestamp("last_location_at", { withTimezone: true }),
    acknowledgedBy: uuid("acknowledged_by").references(() => usersTable.id, { onDelete: "set null" }),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    cancelledByReporter: boolean("cancelled_by_reporter").notNull().default(false),
    /** How the SOS ended and what happened, written by the office when it closes it. Never sent to the driver. */
    closingResult: text("closing_result").$type<SosClosingResult>(),
    closingNote: text("closing_note"),
    // A8 / C18: the app's sosRequestId, so a retried raise is a replay.
    clientRequestId: text("client_request_id"),
  },
  (table) => ({
    reporterIdx: index("incident_reports_reporter_id_idx").on(table.reporterId),
    createdIdx: index("incident_reports_created_at_idx").on(table.createdAt),
    tripIdx: index("incident_reports_trip_id_idx").on(table.tripId),
    tripMessageIdx: index("incident_reports_trip_message_id_idx").on(table.tripMessageId),
    // One report per reporter per chat message: a retried report is a replay.
    chatReportUnique: uniqueIndex("incident_reports_chat_report_unique_idx")
      .on(table.reporterId, table.tripMessageId)
      .where(sql`${table.tripMessageId} is not null`),
    // Part 22 (A8, rule 3): one open SOS per driver. The predicate is
    // SOS_OPEN in the API (lib/sos.ts), tied by a test.
    oneOpenSos: uniqueIndex("incident_reports_one_open_sos")
      .on(table.reporterId)
      .where(sql`${table.type} = 'sos' and ${table.status} in ('open', 'reviewing')`),
    // A8 / C18: one SOS per (driver, sosRequestId).
    sosRequestUnique: uniqueIndex("incident_reports_sos_request_idx")
      .on(table.reporterId, table.clientRequestId)
      .where(sql`${table.type} = 'sos' and ${table.clientRequestId} is not null`),
    fixedLoopRunIdx: index("incident_reports_fixed_loop_run_id_idx").on(table.fixedLoopRunId),
    // Both coordinates or neither, and only an SOS may have neither.
    positionCheck: check(
      "incident_reports_position_check",
      sql`(${table.lat} is null) = (${table.lon} is null) and (${table.type} = 'sos' or ${table.lat} is not null)`,
    ),
    // Only an SOS that is closed, and not by the driver, says how it ended.
    closingCheck: check(
      "incident_reports_closing_check",
      sql`(${table.closingResult} is null and ${table.closingNote} is null) or (${table.type} = 'sos' and ${table.status} = 'resolved' and not ${table.cancelledByReporter} and ${table.closingResult} is not null)`,
    ),
    closingResultCheck: check(
      "incident_reports_closing_result_check",
      sql`${table.closingResult} is null or ${table.closingResult} in (${closingResultList})`,
    ),
    closingNoteCheck: check(
      "incident_reports_closing_note_check",
      sql`${table.closingNote} is null or char_length(${table.closingNote}) between 1 and ${sql.raw(String(SOS_CLOSING_NOTE_MAX))}`,
    ),
  }),
);

/**
 * Part 17: the live location trail of an SOS, appended while it is open or
 * reviewing (lib/sos-db.ts in the API server). `position` is a native
 * Postgres point, x = longitude, y = latitude (no PostGIS needed: the trail
 * is only read back by incident). `captured_at` is the device's capture time
 * after clock-skew correction (C5); one row per (incident, captured_at)
 * makes a retried post a no-op (C18). Points are spaced at least 10 s apart
 * and capped per incident (lib/sos.ts).
 *
 * The incident FK is NO ACTION, never CASCADE (C17, rule 23): the trail is
 * safety evidence. Account deletion keeps it with the incident report (see
 * routes/account-deletion.ts).
 */
export const incidentLocationUpdatesTable = pgTable(
  "incident_location_updates",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    incidentId: integer("incident_id")
      .notNull()
      .references(() => incidentReportsTable.id),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    position: point("position", { mode: "xy" }).notNull(),
    accuracyM: doublePrecision("accuracy_m"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    incidentCapturedUnique: uniqueIndex("incident_location_updates_incident_captured_idx").on(
      table.incidentId,
      table.capturedAt,
    ),
    accuracyCheck: check(
      "incident_location_updates_accuracy_check",
      sql`${table.accuracyM} is null or ${table.accuracyM} >= 0`,
    ),
  }),
);

export type IncidentLocationUpdate = typeof incidentLocationUpdatesTable.$inferSelect;

export const insertIncidentReportSchema = createInsertSchema(incidentReportsTable).omit({
  id: true,
  status: true,
  resolvedAt: true,
  resolvedBy: true,
  createdAt: true,
  reporterId: true,
});
export type InsertIncidentReport = z.infer<typeof insertIncidentReportSchema>;
export type IncidentReport = typeof incidentReportsTable.$inferSelect;
