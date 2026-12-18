import { sql } from "drizzle-orm";
import { boolean, check, date, doublePrecision, foreignKey, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { loopVehiclesTable } from "./loops";

export type FixedLoopStop = { key: string; name: string; lat?: number | null; lon?: number | null };

export const fixedLoopServicesTable = pgTable("fixed_loop_services", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  vehicleId: integer("vehicle_id").notNull().references(() => loopVehiclesTable.id).unique(),
  unitLabel: text("unit_label").notNull(),
  outboundStops: jsonb("outbound_stops").$type<FixedLoopStop[]>().notNull(),
  returnStops: jsonb("return_stops").$type<FixedLoopStop[]>().notNull(),
  enabled: boolean("enabled").notNull().default(false),
}, table => [
  check("fixed_loop_outbound_stops_check", sql`jsonb_typeof(${table.outboundStops}) = 'array' and jsonb_array_length(${table.outboundStops}) >= 2`),
  check("fixed_loop_return_stops_check", sql`jsonb_typeof(${table.returnStops}) = 'array' and jsonb_array_length(${table.returnStops}) >= 2`),
]);

export const fixedLoopRunsTable = pgTable("fixed_loop_runs", {
  id: serial("id").primaryKey(),
  serviceId: integer("service_id").notNull().references(() => fixedLoopServicesTable.id),
  vehicleId: integer("vehicle_id").notNull().references(() => loopVehiclesTable.id),
  unitLabel: text("unit_label").notNull(),
  serviceDate: date("service_date", { mode: "string" }).notNull(),
  direction: text("direction").notNull(),
  departureAt: timestamp("departure_at", { withTimezone: true }).notNull(),
  arrivalAt: timestamp("arrival_at", { withTimezone: true }).notNull(),
  stops: jsonb("stops").$type<FixedLoopStop[]>().notNull(),
  status: text("status").notNull().default("scheduled"),
  currentStopIndex: integer("current_stop_index").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  driverId: uuid("driver_id").references(() => usersTable.id),
  distanceKm: doublePrecision("distance_km"),
  distanceSource: text("distance_source"),
  // Part 24: DB time the winning distance computation started; an older
  // computation never overwrites a newer one (like trips.travelled_km_computed_at).
  distanceComputedAt: timestamp("distance_computed_at", { withTimezone: true }),
}, table => [
  uniqueIndex("fixed_loop_runs_departure_idx").on(table.serviceId, table.departureAt),
  uniqueIndex("fixed_loop_one_active_run_idx").on(table.vehicleId).where(sql`${table.status} in ('boarding', 'on_route')`),
  index("fixed_loop_runs_date_idx").on(table.serviceId, table.serviceDate),
  // Range scans over completed runs by end time (reports, Part 12).
  index("fixed_loop_runs_completed_ended_idx").on(table.endedAt).where(sql`${table.status} = 'completed'`),
  // One driver's completed runs over a period (work summary, Part 18).
  index("fixed_loop_runs_driver_completed_ended_idx").on(table.driverId, table.endedAt).where(sql`${table.status} = 'completed'`),
  check("fixed_loop_run_direction_check", sql`${table.direction} in ('to_asc', 'to_pudtol')`),
  check("fixed_loop_run_distance_source_check", sql`${table.distanceSource} is null or ${table.distanceSource} in ('gps', 'gps_partial', 'no_gps', 'osrm_match', 'osrm_partial')`),
  check("fixed_loop_run_status_check", sql`${table.status} in ('scheduled', 'boarding', 'on_route', 'completed', 'cancelled')`),
  check("fixed_loop_run_times_check", sql`${table.arrivalAt} > ${table.departureAt}`),
  check("fixed_loop_run_stop_index_check", sql`${table.currentStopIndex} >= 0 and ${table.currentStopIndex} < jsonb_array_length(${table.stops})`),
]);

export const fixedLoopReservationsTable = pgTable("fixed_loop_reservations", {
  id: serial("id").primaryKey(),
  runId: integer("run_id").notNull().references(() => fixedLoopRunsTable.id),
  passengerId: uuid("passenger_id").references(() => usersTable.id),
  bookedById: uuid("booked_by_id").notNull().references(() => usersTable.id),
  requestId: text("request_id").notNull(),
  pickupIndex: integer("pickup_index").notNull(),
  dropoffIndex: integer("dropoff_index").notNull(),
  source: text("source").notNull().default("app"),
  status: text("status").notNull().default("confirmed"),
  // Part 23: the passenger's optional reason when they cancel in the app.
  cancelReasonCode: text("cancel_reason_code"),
  cancelDetails: text("cancel_details"),
  // Part 20: the run's driver name when the reservation was completed, so the
  // receipt does not change if the run's driver or their name changes later.
  // Null before this existed (the receipt then reads the run's current driver).
  driverNameSnapshot: text("driver_name_snapshot"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex("fixed_loop_reservation_run_id_idx").on(table.id, table.runId),
  uniqueIndex("fixed_loop_reservation_request_idx").on(table.bookedById, table.requestId),
  uniqueIndex("fixed_loop_passenger_active_run_idx").on(table.runId, table.passengerId).where(sql`${table.status} in ('confirmed', 'boarded')`),
  index("fixed_loop_reservation_passenger_idx").on(table.passengerId, table.createdAt),
  // Completed reservations of a set of runs (work summary passengers, Part 18).
  index("fixed_loop_reservation_run_status_idx").on(table.runId, table.status),
  check("fixed_loop_reservation_stops_check", sql`${table.pickupIndex} >= 0 and ${table.dropoffIndex} > ${table.pickupIndex}`),
  check("fixed_loop_reservation_source_check", sql`(${table.source} = 'app' and ${table.passengerId} is not null) or (${table.source} = 'walk_in' and ${table.passengerId} is null)`),
  check("fixed_loop_reservation_status_check", sql`${table.status} in ('confirmed', 'boarded', 'completed', 'cancelled', 'no_show')`),
  check("fixed_loop_reservation_cancel_reason_check", sql`${table.cancelReasonCode} is null or ${table.cancelReasonCode} in ('changed_mind', 'schedule_changed', 'found_other_ride', 'other')`),
]);

export const fixedLoopPlacesTable = pgTable("fixed_loop_places", {
  id: serial("id").primaryKey(),
  reservationId: integer("reservation_id").notNull(),
  runId: integer("run_id").notNull().references(() => fixedLoopRunsTable.id),
  placeType: text("place_type").notNull(),
  placeNumber: integer("place_number").notNull(),
  segment: integer("segment").notNull(),
  releasedAt: timestamp("released_at", { withTimezone: true }),
}, table => [
  foreignKey({ columns: [table.reservationId, table.runId], foreignColumns: [fixedLoopReservationsTable.id, fixedLoopReservationsTable.runId], name: "fixed_loop_places_reservation_fk" }),
  uniqueIndex("fixed_loop_place_segment_unique_idx").on(table.runId, table.placeType, table.placeNumber, table.segment).where(sql`${table.releasedAt} is null`),
  index("fixed_loop_places_reservation_idx").on(table.reservationId),
  check("fixed_loop_place_number_check", sql`(${table.placeType} = 'seated' and ${table.placeNumber} between 1 and 19) or (${table.placeType} = 'standing' and ${table.placeNumber} between 1 and 10)`),
  check("fixed_loop_place_segment_check", sql`${table.segment} >= 0`),
]);

export const fixedLoopReservationRatingsTable = pgTable("fixed_loop_reservation_ratings", {
  id: uuid("id").primaryKey().defaultRandom(),
  reservationId: integer("reservation_id").notNull().references(() => fixedLoopReservationsTable.id).unique(),
  passengerId: uuid("passenger_id").notNull().references(() => usersTable.id),
  driverId: uuid("driver_id").references(() => usersTable.id),
  rating: integer("rating").notNull(),
  comment: text("comment"),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  check("fixed_loop_reservation_ratings_rating_check", sql`${table.rating} between 1 and 5`),
]);
