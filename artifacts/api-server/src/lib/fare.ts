/**
 * The one trike fare function (race review C7, rule 20). Booking, the fare
 * estimate, the earnings breakdown (lib/earnings.ts), receipts and exports all
 * use it, so a breakdown can mirror the stored fare exactly.
 *
 * Group booking surcharge: the base fare covers hiring the vehicle itself for
 * a point-to-point trip (not a per-seat shared-route fare), but a bigger party
 * means more fuel/wear/time loading, so each seat beyond the first adds a
 * modest flat fee.
 */
export interface FarePolicyParts {
  baseFare: number;
  perKmFare: number;
  minimumFare: number;
  extraPassengerFare: number;
}

/** Seats beyond the first, which each add `extraPassengerFare`. */
export function extraPassengerSeats(passengerCount: number): number {
  return Math.max(0, passengerCount - 1);
}

/** The unrounded fare before the minimum: base + km x perKm + extra seats x fee. */
export function rawFare(distanceKm: number, passengerCount: number, policy: FarePolicyParts): number {
  return (
    policy.baseFare +
    distanceKm * policy.perKmFare +
    extraPassengerSeats(passengerCount) * policy.extraPassengerFare
  );
}

/** `max(minimum, round(base + km x perKm + extra x fee))`, in pesos. */
export function estimateFare(distanceKm: number, passengerCount: number, policy: FarePolicyParts): number {
  return Math.max(policy.minimumFare, Math.round(rawFare(distanceKm, passengerCount, policy)));
}
