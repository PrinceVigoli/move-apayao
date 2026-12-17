import {
  check,
  geometry,
  index,
  integer,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { trikeTerminalsTable } from "./trike-terminals";

/** Walk-up trip lifecycle. `in_progress` is the only open status. */
export const WALK_UP_STATUSES = ["in_progress", "completed", "cancelled"] as const;
export type WalkUpStatus = (typeof WALK_UP_STATUSES)[number];

export const WALK_UP_MAX_PASSENGERS = 6;

/**
 * Walk-up trips (Part 11): a passenger without the app boards a trike, the
 * driver starts and finishes the trip in the Trike Driver app and enters the
 * cash fare. There is no passenger account and no fare breakdown (C9).
 *
 * - One open walk-up per driver (partial unique index, A5).
 * - `client_request_id` makes a retried start idempotent (rule 6).
 * - `distance_m` / `distance_source` are the GPS trail measured from the
 *   driver's location points in [started_at, ended_at] (lib/trail-distance).
 * - Positions are PostGIS points, x = longitude, y = latitude.
 *
 * Account deletion keeps the row for earnings and reports (Task 18) but
 * clears both positions, like the driver's location points (rule 23). The
 * driver FK is never CASCADE (C17).
 */
export const walkUpTripsTable = pgTable(
  "walk_up_trips",
  {
    id: serial("id").primaryKey(),
    driverId: uuid("driver_id")
      .notNull()
      .references(() => usersTable.id),
    terminalId: integer("terminal_id").references(() => trikeTerminalsTable.id),
    serviceClass: text("service_class").notNull(),
    passengerCount: integer("passenger_count").notNull(),
    clientRequestId: text("client_request_id").notNull(),
    status: text("status").notNull().default("in_progress"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    startPosition: geometry("start_position", { type: "point", mode: "xy", srid: 4326 }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endPosition: geometry("end_position", { type: "point", mode: "xy", srid: 4326 }),
    distanceM: integer("distance_m"),
    distanceSource: text("distance_source"),
    fare: numeric("fare", { precision: 10, scale: 2, mode: "number" }),
    // Set only when an admin force-closed the walk-up (D3).
    closedBy: uuid("closed_by").references(() => usersTable.id),
    closeReason: text("close_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    oneOpenPerDriver: uniqueIndex("walk_up_trips_one_open_per_driver")
      .on(table.driverId)
      .where(sql`${table.status} = 'in_progress'`),
    clientRequestUnique: uniqueIndex("walk_up_trips_driver_client_request_idx").on(
      table.driverId,
      table.clientRequestId,
    ),
    driverEndedIdx: index("walk_up_trips_driver_ended_idx").on(table.driverId, table.endedAt),
    terminalIdx: index("walk_up_trips_terminal_idx").on(table.terminalId),
    // Range scans over completed walk-ups by end time (reports, Part 12).
    completedEndedIdx: index("walk_up_trips_completed_ended_idx")
      .on(table.endedAt)
      .where(sql`${table.status} = 'completed'`),
    statusCheck: check(
      "walk_up_trips_status_check",
      sql`${table.status} in ('in_progress', 'completed', 'cancelled')`,
    ),
    serviceClassCheck: check(
      "walk_up_trips_service_class_check",
      sql`${table.serviceClass} in ('ctrike', 'etrike')`,
    ),
    passengerCountCheck: check(
      "walk_up_trips_passenger_count_check",
      sql`${table.passengerCount} between 1 and ${sql.raw(String(WALK_UP_MAX_PASSENGERS))}`,
    ),
    endedCheck: check(
      "walk_up_trips_ended_check",
      sql`(${table.status} = 'in_progress') = (${table.endedAt} is null)`,
    ),
    completedFareCheck: check(
      "walk_up_trips_completed_fare_check",
      sql`${table.status} <> 'completed' or ${table.fare} is not null`,
    ),
    fareCheck: check("walk_up_trips_fare_check", sql`${table.fare} is null or ${table.fare} >= 0`),
    distanceCheck: check(
      "walk_up_trips_distance_check",
      sql`${table.distanceM} is null or ${table.distanceM} >= 0`,
    ),
    distanceSourceCheck: check(
      "walk_up_trips_distance_source_check",
      sql`${table.distanceSource} is null or ${table.distanceSource} in ('gps', 'gps_partial', 'no_gps')`,
    ),
  }),
);

export type WalkUpTrip = typeof walkUpTripsTable.$inferSelect;
