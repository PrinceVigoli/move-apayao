/**
 * The single source of passenger full-screen gates (review B9, cross-cutting
 * rule 14). Both gates are full screen and an RN Modal renders above any
 * View whatever the mount order, so the order is decided here and each gate
 * mounts only when this returns its name. The trike-booking location gate is
 * screen-local and not part of this.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

export const PASSENGER_GATE_ORDER = ["reconsent", "rating"] as const;
export type PassengerGate = (typeof PASSENGER_GATE_ORDER)[number];

export interface PassengerGateState {
  /** Decided from a profile fetched this app session, never a cached one. */
  needsReconsent: boolean;
  /** A completed trip or reservation is waiting for its required rating. */
  hasPendingRating: boolean;
}

export function resolvePassengerGate(state: PassengerGateState): PassengerGate | null {
  const pending: Record<PassengerGate, boolean> = {
    reconsent: state.needsReconsent,
    rating: state.hasPendingRating,
  };
  return PASSENGER_GATE_ORDER.find((g) => pending[g]) ?? null;
}
