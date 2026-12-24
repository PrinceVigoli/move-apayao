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

/**
 * The policy that priced every trip stored with a null `fare_policy_id`:
 * booking falls back to the in-code DEFAULT_FARE_POLICY (routes/fare-policy.ts,
 * id null) when no active policy row exists. Frozen here so historical
 * breakdowns never change if that default is edited later; fare.test.ts pins
 * these values (Task 46 I1 ruling). Changing them needs a migration that
 * stamps the old values onto those trips first.
 */
export const LEGACY_DEFAULT_FARE_POLICY: Readonly<FarePolicyParts> = Object.freeze({
  baseFare: 40,
  perKmFare: 8,
  minimumFare: 40,
  extraPassengerFare: 10,
});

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

/**
 * The km a c-trike fare is charged for: the driver's road to the pickup plus
 * the trip. Every stored fare and every breakdown uses it, so they match. No
 * stored pickup leg (rides from before release 2) counts as 0.
 */
export function chargedKm(trip: { distanceKm: number | null; pickupLegKm: number | null }): number {
  return (trip.distanceKm ?? 0) + (trip.pickupLegKm ?? 0);
}

/** A fare more than this many pesos above the passenger's estimate is asked about; exactly this much is not. */
export const FARE_ASK_OVER_PESOS = 10;

/** An amount as people read it: "₱67", or "₱67.50" when it is not whole. */
export function pesos(amount: number): string {
  return `₱${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

/** The server's own figures for a booking; `pickupLegKm` null = no c-trike is online. */
export interface ServerEstimate {
  fareAmount: number;
  pickupLegKm: number | null;
  tripOnlyFareAmount: number;
}

/**
 * The estimate a booking keeps: the fare on the passenger's screen, so the
 * fare question later compares with what they really saw. A shown fare under
 * the trip alone cannot be right, so the server's own is kept instead. The leg
 * always belongs to the fare that was kept: with the shown fare it is the
 * shown leg, where null means that the screen showed a fare for the trip only
 * and undefined that the app did not say.
 */
export function bookingEstimate(
  shown: { fareAmount?: number; pickupLegKm?: number | null },
  server: ServerEstimate,
): { fareAmount: number; pickupLegKm: number | null } {
  if (shown.fareAmount === undefined || shown.fareAmount < server.tripOnlyFareAmount) {
    return { fareAmount: server.fareAmount, pickupLegKm: server.pickupLegKm };
  }
  return {
    fareAmount: shown.fareAmount,
    pickupLegKm: shown.pickupLegKm === undefined ? server.pickupLegKm : shown.pickupLegKm,
  };
}
