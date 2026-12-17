import { boolean, date, index, jsonb, pgTable, serial, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

/**
 * Part 15 pre-shift self-checks. Every attempt is kept, passed or failed, so
 * admins can see failed attempts even after a retake.
 *
 * - `manila_date` is the server's Manila date at `checked_at` (never sent by
 *   the client, A11).
 * - `answers` is `{ [itemId]: boolean }` with every item of the checklist
 *   (lib/shift-check.ts in the API server); `passed` is true only when every
 *   answer is Yes; `failed_items` lists the No answers.
 * - `app` is the X-Move-App value of the request, null for an old build.
 * - `client_request_id` makes a double tap or retry return the stored
 *   attempt (C18, rule 6).
 *
 * The driver FK is deliberately not CASCADE (C17, rule 23): these are safety
 * records. Account deletion keeps the rows and clears the free-text note.
 */
export const driverShiftChecksTable = pgTable(
  "driver_shift_checks",
  {
    id: serial("id").primaryKey(),
    driverId: uuid("driver_id")
      .notNull()
      .references(() => usersTable.id),
    manilaDate: date("manila_date", { mode: "string" }).notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    answers: jsonb("answers").$type<Record<string, boolean>>().notNull(),
    passed: boolean("passed").notNull(),
    failedItems: text("failed_items").array().notNull().default([]),
    note: text("note"),
    app: text("app"),
    clientRequestId: text("client_request_id").notNull(),
  },
  (table) => ({
    manilaDateDriverIdx: index("driver_shift_checks_manila_date_driver_idx").on(table.manilaDate, table.driverId),
    clientRequestUnique: uniqueIndex("driver_shift_checks_driver_client_request_idx").on(
      table.driverId,
      table.clientRequestId,
    ),
  }),
);

export type DriverShiftCheck = typeof driverShiftChecksTable.$inferSelect;
