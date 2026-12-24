import {
  pgTable,
  serial,
  text,
  uuid,
  boolean,
  doublePrecision,
  timestamp,
  integer,
  index,
  uniqueIndex,
  check,
  foreignKey,
  jsonb,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { farePoliciesTable } from "./fare-policies";
import { fleetVehiclesTable } from "./vehicles";
import { trikeTerminalQueueTable, trikeTerminalsTable } from "./trike-terminals";

export const tripsTable = pgTable(
  "trips",
  {
    id: serial("id").primaryKey(),
    passengerId: uuid("passenger_id")
      .notNull()
      .references(() => usersTable.id),
    driverId: uuid("driver_id").references(() => usersTable.id),
    vehicleId: uuid("vehicle_id").references(() => fleetVehiclesTable.id, {
      onDelete: "set null",
    }),
    pickupLat: doublePrecision("pickup_lat").notNull(),
    pickupLon: doublePrecision("pickup_lon").notNull(),
    pickupAddress: text("pickup_address"),
    // Part 24: how precise the passenger's pickup was when booking. gps = the
    // best device fix; pin_adjusted = the passenger dragged the map pin;
    // terminal = the app defaulted the pickup to the nearest trike terminal (0025).
    pickupAccuracyM: doublePrecision("pickup_accuracy_m"),
    pickupSource: text("pickup_source"),
    dropoffLat: doublePrecision("dropoff_lat").notNull(),
    dropoffLon: doublePrecision("dropoff_lon").notNull(),
    dropoffAddress: text("dropoff_address"),
    // Seats requested for this booking (group booking — one passenger books
    // for their party). Matching only claims a driver whose vehicle
    // capacity can fit this many people; fare scales with it too.
    passengerCount: integer("passenger_count").notNull().default(1),
    // A client-generated key makes booking retries idempotent. Mobile
    // connections commonly drop after the server has committed a request;
    // retrying with the same key must return the original trip, not create a
    // second booking.
    clientRequestId: text("client_request_id"),
    // requested -> matched (offered) -> accepted -> arrived -> in_progress
    // -> completed | cancelled
    // "completing" is a transient claim-lock used only inside the
    // /trips/:id/complete transaction; it is never committed on its own,
    // so it is never visible to a reader outside that transaction.
    status: text("status").notNull().default("requested"),
    fareAmount: doublePrecision("fare_amount"),
    farePolicyId: integer("fare_policy_id").references(() => farePoliciesTable.id),
    distanceKm: doublePrecision("distance_km"),
    routeDurationSeconds: integer("route_duration_seconds"),
    routePolyline: text("route_polyline"),
    distanceSource: text("distance_source"),
    // Release 2: the fare covers driver -> pickup -> destination.
    // distance_km stays the trip leg only. The pickup leg belongs to the driver
    // now offered or assigned; null = none yet, or booked before release 2.
    pickupLegKm: doublePrecision("pickup_leg_km"),
    pickupLegSource: text("pickup_leg_source"),
    // What the booking screen showed, and the pickup leg inside that figure
    // (null leg = the screen showed a fare for the trip only).
    estimatedFareAmount: doublePrecision("estimated_fare_amount"),
    estimatedPickupLegKm: doublePrecision("estimated_pickup_leg_km"),
    // The "keep this ride at the new fare?" question. Supported = the booking
    // app can answer it. A stored 'pending' whose expiry has passed means kept;
    // nothing rewrites the row.
    fareConfirmSupported: boolean("fare_confirm_supported").notNull().default(false),
    fareConfirmStatus: text("fare_confirm_status"),
    fareConfirmExpiresAt: timestamp("fare_confirm_expires_at", { withTimezone: true }),
    // What the passenger asked for (any, ctrike, etrike). Never changes
    // after insert. vehicleClass is the class of the driver currently
    // assigned (set whenever a driver is assigned).
    requestedClass: text("requested_class").notNull().default("any"),
    vehicleClass: text("vehicle_class"),
    // Terminal mode (Part 11): set at booking when the pickup lies inside an
    // open terminal's radius. Offers go to that terminal's queue first; once
    // the queue is exhausted the trip falls back to nearest-driver matching.
    // Kept after the fallback, for per-terminal reporting.
    terminalId: integer("terminal_id").references(() => trikeTerminalsTable.id),
    // Measured kilometres for a completed trip, and how trustworthy: road-
    // matched by OSRM (osrm_match / osrm_partial) or straight lines between
    // GPS points (gps / gps_partial / no_gps). Never the fare basis
    // (distance_km is). travelled_km_computed_at is the DB time the winning
    // computation started; an older computation never overwrites a newer one.
    travelledKm: doublePrecision("travelled_km"),
    travelledKmSource: text("travelled_km_source"),
    travelledKmComputedAt: timestamp("travelled_km_computed_at", { withTimezone: true }),
    // The OSRM-matched route (polyline6). Personal location data: cleared on
    // account deletion of the passenger or the driver.
    travelledPolyline: text("travelled_polyline"),
    cancelReason: text("cancel_reason"),
    cancelReasonCode: text("cancel_reason_code"),
    cancelDetails: text("cancel_details"),
    cancelledBy: uuid("cancelled_by").references(() => usersTable.id),
    // Part 23: who cancelled (passenger | driver | admin | system) and the
    // status the trip was in at that moment. Counts are split by role so a
    // driver is never marked down for a passenger-side cancel.
    cancelledByRole: text("cancelled_by_role"),
    cancelStage: text("cancel_stage"),
    // Old pickup PIN. Release 2 no longer writes, checks or shows it.
    pickupCode: text("pickup_code"),
    matchedAt: timestamp("matched_at", { withTimezone: true }),
    offerExpiresAt: timestamp("offer_expires_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    arrivedAt: timestamp("arrived_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    // Part 20: the driver's name and plate as they were when the trip was
    // completed, so a receipt never changes if the driver is renamed or swaps
    // vehicle. Null on trips completed before this existed (receipts then read
    // the driver's current profile).
    driverNameSnapshot: text("driver_name_snapshot"),
    plateSnapshot: text("plate_snapshot"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    passengerIdx: index("trips_passenger_id_idx").on(table.passengerId),
    driverIdx: index("trips_driver_id_idx").on(table.driverId),
    vehicleIdx: index("trips_vehicle_id_idx").on(table.vehicleId),
    // Supports "WHERE passenger_id = ? ORDER BY created_at DESC" / same for driver
    passengerCreatedIdx: index("trips_passenger_created_idx").on(
      table.passengerId,
      table.createdAt,
    ),
    driverCreatedIdx: index("trips_driver_created_idx").on(table.driverId, table.createdAt),
    terminalIdx: index("trips_terminal_id_idx").on(table.terminalId),
    statusIdx: index("trips_status_idx").on(table.status),
    // Range scans over completed trips by completion time (reports, Part 12).
    completedAtIdx: index("trips_completed_at_idx")
      .on(table.completedAt)
      .where(sql`${table.status} = 'completed'`),
    // One driver's completed trips over a period (earnings, Part 18).
    driverCompletedAtIdx: index("trips_driver_completed_at_idx")
      .on(table.driverId, table.completedAt)
      .where(sql`${table.status} = 'completed'`),
    clientRequestUniqueIdx: uniqueIndex("trips_client_request_id_unique_idx").on(
      table.passengerId,
      table.clientRequestId,
    ),
    // Belt-and-suspenders against double-booking a driver: even if
    // application logic (matching, decline-rematch, etc.) ever has a bug,
    // Postgres itself refuses a second row that would give one driver two
    // simultaneously "live" trips. NULLs (trips with no driver yet, e.g.
    // status = 'requested') never conflict with each other or with this
    // index, since a partial index only covers rows matching the WHERE.
    activeDriverUniqueIdx: uniqueIndex("trips_active_driver_unique_idx")
      .on(table.driverId)
      .where(sql`${table.status} in ('matched', 'accepted', 'arrived', 'in_progress')`),
    activePassengerUniqueIdx: uniqueIndex("trips_active_passenger_unique_idx")
      .on(table.passengerId)
      .where(
        sql`${table.status} in ('requested', 'matched', 'accepted', 'arrived', 'in_progress')`,
      ),
    passengerCountPositiveCheck: check(
      "trips_passenger_count_positive_check",
      sql`${table.passengerCount} between 1 and 15`,
    ),
    coordinatesCheck: check(
      "trips_coordinates_check",
      sql`${table.pickupLat} between -90 and 90 and ${table.dropoffLat} between -90 and 90 and ${table.pickupLon} between -180 and 180 and ${table.dropoffLon} between -180 and 180`,
    ),
    fareNonnegativeCheck: check(
      "trips_fare_nonnegative_check",
      sql`${table.fareAmount} is null or ${table.fareAmount} >= 0`,
    ),
    distanceNonnegativeCheck: check(
      "trips_distance_nonnegative_check",
      sql`${table.distanceKm} is null or ${table.distanceKm} >= 0`,
    ),
    pickupLegNonnegativeCheck: check(
      "trips_pickup_leg_nonnegative_check",
      sql`${table.pickupLegKm} is null or ${table.pickupLegKm} >= 0`,
    ),
    pickupLegSourceCheck: check(
      "trips_pickup_leg_source_check",
      sql`${table.pickupLegSource} is null or ${table.pickupLegSource} in ('osrm', 'straight_line')`,
    ),
    estimatedFareNonnegativeCheck: check(
      "trips_estimated_fare_nonnegative_check",
      sql`${table.estimatedFareAmount} is null or ${table.estimatedFareAmount} >= 0`,
    ),
    estimatedPickupLegNonnegativeCheck: check(
      "trips_estimated_pickup_leg_nonnegative_check",
      sql`${table.estimatedPickupLegKm} is null or ${table.estimatedPickupLegKm} >= 0`,
    ),
    fareConfirmStatusCheck: check(
      "trips_fare_confirm_status_check",
      sql`${table.fareConfirmStatus} is null or ${table.fareConfirmStatus} in ('pending', 'kept', 'declined')`,
    ),
    fareConfirmTogetherCheck: check(
      "trips_fare_confirm_together_check",
      sql`(${table.fareConfirmStatus} is null) = (${table.fareConfirmExpiresAt} is null)`,
    ),
    requestedClassCheck: check(
      "trips_requested_class_check",
      sql`${table.requestedClass} in ('any', 'ctrike', 'etrike')`,
    ),
    vehicleClassCheck: check(
      "trips_vehicle_class_check",
      sql`${table.vehicleClass} is null or ${table.vehicleClass} in ('ejeep', 'ctrike', 'etrike')`,
    ),
    travelledKmSourceCheck: check(
      "trips_travelled_km_source_check",
      sql`${table.travelledKmSource} is null or ${table.travelledKmSource} in ('gps', 'gps_partial', 'no_gps', 'osrm_match', 'osrm_partial')`,
    ),
    pickupSourceCheck: check(
      "trips_pickup_source_check",
      sql`${table.pickupSource} is null or ${table.pickupSource} in ('gps', 'pin_adjusted', 'terminal')`,
    ),
    pickupAccuracyCheck: check(
      "trips_pickup_accuracy_check",
      sql`${table.pickupAccuracyM} is null or ${table.pickupAccuracyM} >= 0`,
    ),
    statusCheck: check(
      "trips_status_check",
      sql`${table.status} in ('requested', 'matched', 'accepted', 'arrived', 'in_progress', 'completing', 'completed', 'cancelled')`,
    ),
    cancelledByRoleCheck: check(
      "trips_cancelled_by_role_check",
      sql`${table.cancelledByRole} is null or ${table.cancelledByRole} in ('passenger', 'driver', 'admin', 'system')`,
    ),
    cancelStageCheck: check(
      "trips_cancel_stage_check",
      sql`${table.cancelStage} is null or ${table.cancelStage} in ('requested', 'matched', 'accepted', 'arrived', 'in_progress')`,
    ),
    // Every cancelled trip says who cancelled it (Part 23; backfilled by 0012).
    cancelledHasRoleCheck: check(
      "trips_cancelled_has_role_check",
      sql`${table.status} <> 'cancelled' or ${table.cancelledByRole} is not null`,
    ),
  }),
);

export const tripRatingsTable = pgTable(
  "trip_ratings",
  {
    id: serial("id").primaryKey(),
    tripId: integer("trip_id")
      .notNull()
      .references(() => tripsTable.id),
    raterId: uuid("rater_id")
      .notNull()
      .references(() => usersTable.id),
    rateeId: uuid("ratee_id")
      .notNull()
      .references(() => usersTable.id),
    rating: integer("rating").notNull(), // 1-5
    comment: text("comment"),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tripIdx: index("trip_ratings_trip_id_idx").on(table.tripId),
    rateeIdx: index("trip_ratings_ratee_id_idx").on(table.rateeId),
    // Application checks improve the error message; this constraint is what
    // prevents duplicate ratings when two requests arrive concurrently.
    tripRaterUniqueIdx: uniqueIndex("trip_ratings_trip_rater_unique_idx").on(
      table.tripId,
      table.raterId,
    ),
    ratingRangeCheck: check(
      "trip_ratings_rating_range_check",
      sql`${table.rating} between 1 and 5`,
    ),
    differentUsersCheck: check(
      "trip_ratings_different_users_check",
      sql`${table.raterId} <> ${table.rateeId}`,
    ),
  }),
);

/** How a ride offer was made: from a terminal queue, or by nearest-driver matching. */
export const OFFER_MODES = ["terminal", "nearest"] as const;
export type OfferMode = (typeof OFFER_MODES)[number];

/**
 * How an offer ended. Null while the offer is open.
 * - accepted: the driver accepted.
 * - declined: the driver declined.
 * - expired: the offer TTL ran out.
 * - walk_up: the driver started a walk-up trip, which released the offer (A5).
 * - shift_check: the driver lost today's pre-shift check (Part 15), which
 *   released the offer. The server stopped producing it on 2026-12-23 (no
 *   pre-shift check); the value stays for stored rows and the DB CHECK.
 */
export const OFFER_OUTCOMES = ["accepted", "declined", "expired", "walk_up", "shift_check"] as const;
export type OfferOutcome = (typeof OFFER_OUTCOMES)[number];

/**
 * One row per driver a trip was offered to (race review A3). The unique
 * (trip_id, driver_id) means a trip is never offered to the same driver
 * twice, so a decline or expiry never ping-pongs between two drivers, and
 * "queue exhausted" is "every open queue entry has a row here". Written in
 * the same transaction as the transition to `matched`.
 *
 * Account deletion keeps these rows: they hold no location or contact data
 * and point at the anonymised user (C17, never CASCADE).
 */
export const tripOfferAttemptsTable = pgTable(
  "trip_offer_attempts",
  {
    id: serial("id").primaryKey(),
    tripId: integer("trip_id")
      .notNull()
      .references(() => tripsTable.id),
    driverId: uuid("driver_id")
      .notNull()
      .references(() => usersTable.id),
    mode: text("mode").notNull(),
    offeredAt: timestamp("offered_at", { withTimezone: true }).notNull().defaultNow(),
    outcome: text("outcome"),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    // Release 2: what this driver was offered. Null on older attempts.
    pickupLegKm: doublePrecision("pickup_leg_km"),
    pickupLegSource: text("pickup_leg_source"),
    fareAmount: doublePrecision("fare_amount"),
    // The queue entry the accept closed, so a declined fare can give the place
    // back. Queue rows stay deletable: the link is simply cleared.
    closedQueueEntryId: integer("closed_queue_entry_id"),
  },
  (table) => ({
    tripDriverUniqueIdx: uniqueIndex("trip_offer_attempts_trip_driver_unique_idx").on(
      table.tripId,
      table.driverId,
    ),
    driverIdx: index("trip_offer_attempts_driver_idx").on(table.driverId),
    // Named by hand: the generated name is over Postgres's 63 characters.
    closedQueueEntryFk: foreignKey({
      columns: [table.closedQueueEntryId],
      foreignColumns: [trikeTerminalQueueTable.id],
      name: "trip_offer_attempts_closed_queue_entry_fk",
    }).onDelete("set null"),
    modeCheck: check(
      "trip_offer_attempts_mode_check",
      sql`${table.mode} in ('terminal', 'nearest')`,
    ),
    outcomeCheck: check(
      "trip_offer_attempts_outcome_check",
      sql`${table.outcome} is null or ${table.outcome} in ('accepted', 'declined', 'expired', 'walk_up', 'shift_check')`,
    ),
  }),
);

export type TripOfferAttempt = typeof tripOfferAttemptsTable.$inferSelect;

export const insertTripSchema = createInsertSchema(tripsTable).omit({
  id: true,
  createdAt: true,
  terminalId: true,
  driverId: true,
  vehicleId: true,
  status: true,
  fareAmount: true,
  farePolicyId: true,
  distanceKm: true,
  routeDurationSeconds: true,
  routePolyline: true,
  distanceSource: true,
  pickupLegKm: true,
  pickupLegSource: true,
  estimatedFareAmount: true,
  estimatedPickupLegKm: true,
  fareConfirmSupported: true,
  fareConfirmStatus: true,
  fareConfirmExpiresAt: true,
  vehicleClass: true,
  travelledKm: true,
  travelledKmSource: true,
  travelledKmComputedAt: true,
  travelledPolyline: true,
  pickupCode: true,
  matchedAt: true,
  offerExpiresAt: true,
  acceptedAt: true,
  arrivedAt: true,
  startedAt: true,
  completedAt: true,
  cancelledAt: true,
  cancelReason: true,
  cancelReasonCode: true,
  cancelDetails: true,
  cancelledBy: true,
  cancelledByRole: true,
  cancelStage: true,
});
export type InsertTrip = z.infer<typeof insertTripSchema>;
export type Trip = typeof tripsTable.$inferSelect;

export const insertTripRatingSchema = createInsertSchema(tripRatingsTable).omit({
  id: true,
  createdAt: true,
  raterId: true,
  rateeId: true,
});
export type InsertTripRating = z.infer<typeof insertTripRatingSchema>;
export type TripRating = typeof tripRatingsTable.$inferSelect;
