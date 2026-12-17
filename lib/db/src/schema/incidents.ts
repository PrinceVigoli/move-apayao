import {
  pgTable,
  serial,
  text,
  uuid,
  doublePrecision,
  timestamp,
  index,
  integer,
  bigint,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { tripsTable } from "./trips";
import { tripMessagesTable } from "./trip-chat";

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
    type: text("type").notNull(), // accident | flood | fleet_issue | safety_report | chat_report
    lat: doublePrecision("lat").notNull(),
    lon: doublePrecision("lon").notNull(),
    severity: text("severity").notNull(), // low | medium | high | critical
    description: text("description"),
    photoUrl: text("photo_url"),
    status: text("status").notNull().default("open"), // open | reviewing | resolved
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => usersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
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
  }),
);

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
