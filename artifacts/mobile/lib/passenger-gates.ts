/**
 * The single source of passenger full-screen gates (review B9, cross-cutting
 * rule 14). Every gate is full screen, and an RN Modal renders above any
 * View whatever the mount order, so the order is decided here. Each gate
 * mounts only when this returns its name without deferral. The trike-booking
 * location gate is screen-local and not part of this.
 *
 * The question about a new fare comes first: it has a time limit, and it is
 * about the ride itself.
 *
 * Re-consent is deferred to a non-blocking banner while the passenger has an
 * active ride, or while that is not yet known, so live tracking is never
 * covered mid-ride (rider safety). While it is deferred the rating prompt
 * waits too: re-consent always comes before it.
 *
 * The rating of an earlier ride waits in the same way, without a banner: it
 * has no way out, so it would lock the passenger out of the map, Cancel and
 * Emergency. It stays required and comes as soon as no ride is on.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

export const PASSENGER_GATE_ORDER = ["fare_confirm", "reconsent", "rating"] as const;
export type PassengerGate = (typeof PASSENGER_GATE_ORDER)[number];

export interface PassengerGateState {
  /** A driver from farther away accepted and the passenger has not answered. */
  fareConfirmPending?: boolean;
  /** Decided from a profile fetched this app session, never a cached one. */
  needsReconsent: boolean;
  /** A completed trip or reservation is waiting for its required rating. */
  hasPendingRating: boolean;
  /** An active trike trip or e-jeep ride; "unknown" until fetched this session. */
  activeRide: boolean | "unknown";
  /** The same, and also true while a driver is being looked for. */
  openRide: boolean | "unknown";
}

export interface PassengerGateDecision {
  gate: PassengerGate | null;
  /** Waits because of a ride: re-consent shows as a banner, the rating not at all. */
  deferred: boolean;
}

export function resolvePassengerGate(state: PassengerGateState): PassengerGateDecision {
  const pending: Record<PassengerGate, boolean> = {
    fare_confirm: state.fareConfirmPending === true,
    reconsent: state.needsReconsent,
    rating: state.hasPendingRating,
  };
  const gate = PASSENGER_GATE_ORDER.find((g) => pending[g]) ?? null;
  const deferred =
    (gate === "reconsent" && state.activeRide !== false) || (gate === "rating" && state.openRide !== false);
  return { gate, deferred };
}

/** Trike trip statuses during which the passenger is riding or being picked up. */
export const ACTIVE_TRIP_STATUSES: readonly string[] = ["accepted", "arrived", "in_progress"];
/** Booked and not over. While a driver is being looked for, one can accept any moment. */
export const OPEN_TRIP_STATUSES: readonly string[] = ["requested", "matched", ...ACTIVE_TRIP_STATUSES];
/** E-jeep run statuses during which the vehicle is boarding or on the road. */
export const ACTIVE_RUN_STATUSES: readonly string[] = ["boarding", "on_route"];

/**
 * Whether the passenger has an active ride, from session-latched data
 * (lib/session-latch.ts; undefined = not fetched successfully this session).
 * An e-jeep ride is active when the passenger has boarded, or holds a
 * confirmed place on a run that is boarding or on the road. A run of an
 * earlier day that nobody ended is not a ride: it would hold a gate back for
 * ever.
 */
export function deriveActiveRide(
  input: {
    trips?: readonly { status: string }[];
    reservations?: readonly { status: string; run: { status: string; serviceDate: string } }[];
    /** The day in Manila. */
    today: string;
  },
  tripStatuses = ACTIVE_TRIP_STATUSES,
): boolean | "unknown" {
  if (input.trips === undefined || input.reservations === undefined) return "unknown";
  const trip = input.trips.some((t) => tripStatuses.includes(t.status));
  const ride = input.reservations.some(
    (r) =>
      r.run.serviceDate >= input.today &&
      (r.status === "boarded" || (r.status === "confirmed" && ACTIVE_RUN_STATUSES.includes(r.run.status))),
  );
  return trip || ride;
}
