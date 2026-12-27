import {
  check,
  doublePrecision,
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
import { loopRoutesTable, loopStopsTable } from "./loops";

/** Literal SQL list for a check constraint, e.g. `'a', 'b'`. Values are code constants. */
const sqlList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const ETRIKE_SERVICE = "etrike" as const;

export const ETRIKE_WAIT_STATUSES = ["waiting", "served", "expired", "cancelled"] as const;
export type EtrikeWaitStatus = (typeof ETRIKE_WAIT_STATUSES)[number];

export const ETRIKE_WAIT_END_REASONS = [
  "served",
  "passenger_cancelled",
  "expired",
  "stop_retired",
  "route_inactive",
  "account_deleted",
] as const;
export type EtrikeWaitEndReason = (typeof ETRIKE_WAIT_END_REASONS)[number];

/** A passenger's "I'm waiting" signal at an e-trike stop. */
export const etrikeWaitsTable = pgTable(
  "etrike_waits",
  {
    id: serial("id").primaryKey(),
    routeId: integer("route_id")
      .notNull()
      .references(() => loopRoutesTable.id),
    stopId: integer("stop_id")
      .notNull()
      .references(() => loopStopsTable.id),
    passengerId: uuid("passenger_id")
      .notNull()
      .references(() => usersTable.id),
    clientRequestId: text("client_request_id").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedReason: text("ended_reason"),
    servedByDriverId: uuid("served_by_driver_id").references(() => usersTable.id),
    // Release 2: waiting at a point on the route line, between stops. stopId is
    // then the next stop after the point, so old driver apps still count the wait.
    spotLat: doublePrecision("spot_lat"),
    spotLon: doublePrecision("spot_lon"),
    /** Metres along the route line. */
    spotMeasureM: doublePrecision("spot_measure_m"),
  },
  (table) => ({
    clientRequestIdx: uniqueIndex("etrike_waits_client_request_idx").on(table.passengerId, table.clientRequestId),
    oneWaitingIdx: uniqueIndex("etrike_waits_one_waiting_idx")
      .on(table.passengerId)
      .where(sql`${table.status} = 'waiting'`),
    stopWaitingIdx: index("etrike_waits_stop_waiting_idx")
      .on(table.stopId)
      .where(sql`${table.status} = 'waiting'`),
    statusCheck: check("etrike_waits_status_check", sql`${table.status} in (${sqlList(ETRIKE_WAIT_STATUSES)})`),
    spotCheck: check("etrike_waits_spot_check", sql`(${table.spotLat} is null) = (${table.spotLon} is null)`),
    endedReasonCheck: check(
      "etrike_waits_ended_reason_check",
      sql`${table.endedReason} is null or ${table.endedReason} in (${sqlList(ETRIKE_WAIT_END_REASONS)})`,
    ),
  }),
);

/** One e-trike driver's on-duty stretch; `distance_km` is the GPS distance stored when it closes. */
export const etrikeDutySessionsTable = pgTable(
  "etrike_duty_sessions",
  {
    id: serial("id").primaryKey(),
    driverId: uuid("driver_id")
      .notNull()
      .references(() => usersTable.id),
    routeId: integer("route_id")
      .notNull()
      .references(() => loopRoutesTable.id),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    distanceKm: numeric("distance_km", { precision: 10, scale: 3 }),
  },
  (table) => ({
    openIdx: uniqueIndex("etrike_duty_sessions_open_idx")
      .on(table.driverId)
      .where(sql`${table.endedAt} is null`),
  }),
);

export type EtrikeWait = typeof etrikeWaitsTable.$inferSelect;
export type EtrikeDutySession = typeof etrikeDutySessionsTable.$inferSelect;
