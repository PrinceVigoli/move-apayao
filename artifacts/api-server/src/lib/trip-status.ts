/**
 * The one home for trip status sets (race review C1, rule 2). Inline status
 * arrays are not allowed elsewhere. A pure test ties DRIVER_ACTIVE and
 * PASSENGER_ACTIVE to the predicates of the partial unique indexes
 * `trips_active_driver_unique_idx` and `trips_active_passenger_unique_idx`.
 *
 * `completing` is a transient claim lock that the complete transaction sets
 * and replaces with `completed` before it commits. It is never committed, so
 * it is in no set.
 */

export const TRIP_STATUSES = [
  "requested",
  "matched",
  "accepted",
  "arrived",
  "in_progress",
  "completing",
  "completed",
  "cancelled",
] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];

/** The driver is busy: one per driver (trips_active_driver_unique_idx). */
export const DRIVER_ACTIVE = ["matched", "accepted", "arrived", "in_progress"] as const satisfies readonly TripStatus[];

/** The passenger has a live booking: one per passenger (trips_active_passenger_unique_idx). */
export const PASSENGER_ACTIVE = [
  "requested",
  "matched",
  "accepted",
  "arrived",
  "in_progress",
] as const satisfies readonly TripStatus[];

/** A participant may cancel; never once the ride is in progress. */
export const CANCELLABLE = ["requested", "matched", "accepted", "arrived"] as const satisfies readonly TripStatus[];

/** Part 23: a passenger cancels before pickup (requested..arrived). */
export const PASSENGER_CANCELLABLE = CANCELLABLE;

/** Part 23: passenger stages before a driver accepted (the pre-accept reason set). */
export const PRE_ACCEPT = ["requested", "matched"] as const satisfies readonly TripStatus[];

/** Part 23: a driver cancels only a ride they accepted; an offer is declined instead. */
export const DRIVER_CANCELLABLE = ["accepted", "arrived"] as const satisfies readonly TripStatus[];

/** Part 23: an admin may cancel any live (non-final) trip, in_progress included. */
export const ADMIN_CANCELLABLE = PASSENGER_ACTIVE;

/** A share link may be created only once a driver accepted (C1 overrides Part 21). */
export const SHAREABLE = ["accepted", "arrived", "in_progress"] as const satisfies readonly TripStatus[];

/** The driver's live position is visible to the passenger / share page. */
export const POSITION_VISIBLE = ["accepted", "arrived", "in_progress"] as const satisfies readonly TripStatus[];

/**
 * Part 25: in-app navigation has a destination: the pickup while `accepted`,
 * the drop-off while `in_progress`. Other statuses get 409.
 */
export const NAVIGABLE = ["accepted", "in_progress"] as const satisfies readonly TripStatus[];

/**
 * Part 26: the passenger and the assigned driver may send chat messages.
 * A completed trip also stays open for 30 minutes (lib/chat.ts chatWindow).
 */
export const CHAT_OPEN = ["accepted", "arrived", "in_progress"] as const satisfies readonly TripStatus[];

/** Location points captured while the driver works the trip (the GPS km window). */
export const CAPTURE = ["accepted", "arrived", "in_progress", "completed"] as const satisfies readonly TripStatus[];

/** The ride that an SOS belongs to. An offer the driver has not answered is not their ride. */
export const SOS_RIDE = ["accepted", "arrived", "in_progress"] as const satisfies readonly TripStatus[];

/** Finished: nothing changes a trip in one of these. */
export const TERMINAL = ["completed", "cancelled"] as const satisfies readonly TripStatus[];

/** An admin may force-close a stuck trip in any live status (D3). */
export const FORCE_CLOSABLE = PASSENGER_ACTIVE;

export function forceCloseAllowed(status: string): boolean {
  return (FORCE_CLOSABLE as readonly string[]).includes(status);
}

/**
 * A force-close may mark a trip completed only once a driver accepted it;
 * a requested or matched trip can only be cancelled (review M2).
 */
export const FORCE_COMPLETABLE = ["accepted", "arrived", "in_progress"] as const satisfies readonly TripStatus[];

export function forceCloseOutcomeAllowed(status: string, outcome: "completed" | "cancelled"): boolean {
  if (!forceCloseAllowed(status)) return false;
  return outcome === "cancelled" || (FORCE_COMPLETABLE as readonly string[]).includes(status);
}
