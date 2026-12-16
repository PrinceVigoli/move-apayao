import {
  check,
  geometry,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";

/** Literal SQL list for a check constraint, e.g. `'a', 'b'`. Values are code constants. */
const sqlList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const TERMINAL_STATUSES = ["open", "closed"] as const;
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];

export const TERMINAL_RADIUS_MIN_M = 25;
export const TERMINAL_RADIUS_MAX_M = 500;
export const TERMINAL_RADIUS_DEFAULT_M = 75;

/**
 * Trike terminals (Part 11). `position` is a PostGIS point (x = longitude,
 * y = latitude), the same convention as charging_stations. Terminals are
 * never deleted; closing one is the replacement.
 */
export const trikeTerminalsTable = pgTable(
  "trike_terminals",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    position: geometry("position", { type: "point", mode: "xy", srid: 4326 }).notNull(),
    radiusM: integer("radius_m").notNull().default(TERMINAL_RADIUS_DEFAULT_M),
    status: text("status").notNull().default("open"),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    positionIdx: index("trike_terminals_position_gist_idx").using("gist", table.position),
    radiusCheck: check(
      "trike_terminals_radius_check",
      sql`${table.radiusM} between ${sql.raw(String(TERMINAL_RADIUS_MIN_M))} and ${sql.raw(String(TERMINAL_RADIUS_MAX_M))}`,
    ),
    statusCheck: check(
      "trike_terminals_status_check",
      sql`${table.status} in (${sqlList(TERMINAL_STATUSES)})`,
    ),
  }),
);

/** Each terminal keeps one line per trike class (Part 22). */
export const TERMINAL_QUEUE_CLASSES = ["ctrike", "etrike"] as const;
export type TerminalQueueClass = (typeof TERMINAL_QUEUE_CLASSES)[number];

/**
 * Why a queue entry closed.
 * - left: the driver tapped Leave.
 * - offline: the shift ended (going offline, sign-out, deactivation, approval change).
 * - accepted: a terminal-mode offer was accepted (Task 24).
 * - trip: an ordinary (non-terminal) trip was accepted (C12).
 * - out_of_radius: outside the terminal radius for 3 minutes.
 * - location_stale: no fresh location for the dispatch freshness window.
 * - terminal_closed: an admin closed the terminal.
 * - walk_up: the driver started a walk-up trip (Task 24).
 * - offer_timeout: three consecutive expired offers (C11, Task 24).
 * - reclassed: an admin changed the driver's service class (the line no longer fits).
 */
export const TERMINAL_QUEUE_LEAVE_REASONS = [
  "left",
  "offline",
  "accepted",
  "trip",
  "out_of_radius",
  "location_stale",
  "terminal_closed",
  "walk_up",
  "offer_timeout",
  "reclassed",
] as const;
export type TerminalQueueLeaveReason = (typeof TERMINAL_QUEUE_LEAVE_REASONS)[number];

/**
 * Terminal queue entries. An entry is open while `left_at` is null. The
 * partial unique index allows one open entry per driver, across all
 * terminals and lines. Closed rows are kept as an operational history; the
 * driver FK is never CASCADE (users are anonymised, not deleted; C17).
 */
export const trikeTerminalQueueTable = pgTable(
  "trike_terminal_queue",
  {
    id: serial("id").primaryKey(),
    terminalId: integer("terminal_id")
      .notNull()
      .references(() => trikeTerminalsTable.id),
    driverId: uuid("driver_id")
      .notNull()
      .references(() => usersTable.id),
    serviceClass: text("service_class").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp("left_at", { withTimezone: true }),
    leaveReason: text("leave_reason"),
    // Offers this entry let expire in a row (C11). A decline resets it;
    // reaching QUEUE_RULES[class].maxConsecutiveExpiredOffers closes the
    // entry with `offer_timeout`.
    consecutiveExpiredOffers: integer("consecutive_expired_offers").notNull().default(0),
  },
  (table) => ({
    oneOpenPerDriver: uniqueIndex("trike_terminal_queue_open_driver_idx")
      .on(table.driverId)
      .where(sql`${table.leftAt} is null`),
    openLineOrder: index("trike_terminal_queue_open_line_idx")
      .on(table.terminalId, table.serviceClass, table.joinedAt, table.id)
      .where(sql`${table.leftAt} is null`),
    driverIdx: index("trike_terminal_queue_driver_idx").on(table.driverId),
    serviceClassCheck: check(
      "trike_terminal_queue_service_class_check",
      sql`${table.serviceClass} in (${sqlList(TERMINAL_QUEUE_CLASSES)})`,
    ),
    leaveReasonCheck: check(
      "trike_terminal_queue_leave_reason_check",
      sql`${table.leaveReason} is null or ${table.leaveReason} in (${sqlList(TERMINAL_QUEUE_LEAVE_REASONS)})`,
    ),
    leftConsistencyCheck: check(
      "trike_terminal_queue_left_check",
      sql`(${table.leftAt} is null) = (${table.leaveReason} is null)`,
    ),
  }),
);

export type TrikeTerminal = typeof trikeTerminalsTable.$inferSelect;
export type TrikeTerminalQueueEntry = typeof trikeTerminalQueueTable.$inferSelect;
