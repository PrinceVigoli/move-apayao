import { sql } from "drizzle-orm";
import { boolean, check, date, doublePrecision, foreignKey, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { loopVehiclesTable } from "./loops";

export type FixedLoopStop = { key: string; name: string; lat?: number | null; lon?: number | null };

/**
 * The road one direction of the service takes. Passengers may pick a spot on it
 * only once an admin has confirmed it (`confirmedAt`). Where each stop lies along
 * the line is worked out from the stop list, never stored.
 */
export type FixedLoopRoadLine = {
  /** Google encoding, precision 5. */
  polyline: string;
  lengthM: number;
  source: "saved_loop" | "osrm";
  /** loop_routes.id the line was copied from; null for an OSRM line. */
  sourceRouteId: number | null;
  builtAt: string;
  confirmedAt: string | null;
};

/** Why a trip was cancelled, or ended on the way. In the order of the office's window. */
export const FIXED_LOOP_CANCEL_REASONS = ["broken", "weather", "road_closed", "no_driver", "holiday", "other"] as const;
export type FixedLoopCancelReason = (typeof FIXED_LOOP_CANCEL_REASONS)[number];
/** Who took a trip away. "switch": the office switched the whole e-jeep off. */
export const FIXED_LOOP_CANCELLERS = ["driver", "office", "switch"] as const;
export type FixedLoopCanceller = (typeof FIXED_LOOP_CANCELLERS)[number];

const listOf = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

export const fixedLoopServicesTable = pgTable("fixed_loop_services", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  vehicleId: integer("vehicle_id").notNull().references(() => loopVehiclesTable.id).unique(),
  unitLabel: text("unit_label").notNull(),
  outboundStops: jsonb("outbound_stops").$type<FixedLoopStop[]>().notNull(),
  returnStops: jsonb("return_stops").$type<FixedLoopStop[]>().notNull(),
  outboundLine: jsonb("outbound_line").$type<FixedLoopRoadLine>(),
  returnLine: jsonb("return_line").$type<FixedLoopRoadLine>(),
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
  /**
   * Set on a cancelled trip, and on a completed one that ended on the way.
   * No reason: the driver's app sends none, or an older server cancelled it.
   */
  cancelReasonCode: text("cancel_reason_code").$type<FixedLoopCancelReason>(),
  cancelledBy: text("cancelled_by").$type<FixedLoopCanceller>(),
  /** When it was brought back the last time. Who read then that it runs after all waits from that moment on, however late it is. */
  restoredAt: timestamp("restored_at", { withTimezone: true }),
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
  check("fixed_loop_run_cancel_reason_check", sql`${table.cancelReasonCode} is null or ${table.cancelReasonCode} in (${listOf(FIXED_LOOP_CANCEL_REASONS)})`),
  check("fixed_loop_run_cancelled_by_check", sql`${table.cancelledBy} is null or ${table.cancelledBy} in (${listOf(FIXED_LOOP_CANCELLERS)})`),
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
  // Release 2: getting on or off between stops. A spot keeps the point on the
  // road line, never the passenger's own position. The indexes above still say
  // which segments the place is held for.
  pickupKind: text("pickup_kind").notNull().default("stop"),
  dropoffKind: text("dropoff_kind").notNull().default("stop"),
  pickupLat: doublePrecision("pickup_lat"),
  pickupLon: doublePrecision("pickup_lon"),
  dropoffLat: doublePrecision("dropoff_lat"),
  dropoffLon: doublePrecision("dropoff_lon"),
  /** Metres along the run's road line. */
  pickupMeasureM: doublePrecision("pickup_measure_m"),
  boardedAt: timestamp("boarded_at", { withTimezone: true }),
  /** The run's stop when they got on; may differ from pickupIndex. */
  boardedStopIndex: integer("boarded_stop_index"),
  /** Who marked the no-show: the driver, or the end of the run. */
  noShowSource: text("no_show_source"),
  /**
   * When the TRIP took the ride away: cancelled, or ended on the way. Never set
   * by the passenger's own cancel. It stays when the trip runs again and the
   * passenger must book again.
   */
  runCancelledAt: timestamp("run_cancelled_at", { withTimezone: true }),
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
  check("fixed_loop_reservation_pickup_kind_check", sql`${table.pickupKind} in ('stop', 'spot')`),
  check("fixed_loop_reservation_dropoff_kind_check", sql`${table.dropoffKind} in ('stop', 'spot', 'tell_driver')`),
  check("fixed_loop_reservation_pickup_spot_check", sql`(${table.pickupLat} is not null) = (${table.pickupKind} = 'spot') and (${table.pickupLon} is not null) = (${table.pickupKind} = 'spot')`),
  check("fixed_loop_reservation_dropoff_spot_check", sql`(${table.dropoffLat} is not null) = (${table.dropoffKind} = 'spot') and (${table.dropoffLon} is not null) = (${table.dropoffKind} = 'spot')`),
  check("fixed_loop_reservation_no_show_source_check", sql`${table.noShowSource} is null or ${table.noShowSource} in ('driver', 'run_end')`),
]);

/**
 * One row per driver tap of "1 hopped on" / "1 got off". The unique
 * (run_id, tap_id) makes a tap sent twice over a weak signal count once.
 */
export const fixedLoopTapsTable = pgTable("fixed_loop_taps", {
  id: serial("id").primaryKey(),
  runId: integer("run_id").notNull().references(() => fixedLoopRunsTable.id),
  tapId: text("tap_id").notNull(),
  kind: text("kind").notNull(),
  actorId: uuid("actor_id").notNull().references(() => usersTable.id),
  // The rider and place the tap gave or freed: a record of the answer, not a link.
  reservationId: integer("reservation_id"),
  placeType: text("place_type"),
  placeNumber: integer("place_number"),
  stopIndex: integer("stop_index").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex("fixed_loop_taps_run_tap_idx").on(table.runId, table.tapId),
  check("fixed_loop_tap_kind_check", sql`${table.kind} in ('on', 'off')`),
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
