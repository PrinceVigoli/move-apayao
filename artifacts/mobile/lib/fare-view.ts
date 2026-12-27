/**
 * What the c-trike booking screen says about the price: the two parts of the
 * estimate (driver to pickup, and the trip), the button, and what is sent
 * with a booking. Generated types are imported as types only, so it is unit
 * tested with node:test.
 *
 * `pickupLegKm` has three cases: a number (a c-trike is online), null (nobody
 * is online, so the fare is for the trip only) and missing (an older server
 * that knows the trip only).
 */
import type { CreateTripBody, TripFarePreviewResponse } from "@workspace/api-client-react";
import { minutesForKm, minutesText } from "./trip-minutes";

/** An older estimate is asked again: while the screen is in front, and before a booking. */
export const FARE_MAX_AGE_MS = 60_000;

export type FareEstimate = Pick<TripFarePreviewResponse, "fareAmount"> &
  Partial<TripFarePreviewResponse>;

const centavos = (amount: number) => Math.round(amount * 100);

/** "₱68", or "₱67.50" when there are centavos. */
export function peso(amount: number): string {
  const c = centavos(amount);
  return `₱${c % 100 === 0 ? c / 100 : (c / 100).toFixed(2)}`;
}

/** "1.5 km", "about 1.5 km" for a guess. A driver beside them is not "0.0 km" away; the driver's app says the same. */
export function kmText(km: number, approximate = false): string {
  if (km < 0.05) return "under 0.1 km";
  return `${approximate ? "about " : ""}${km.toFixed(1)} km`;
}

export interface FareView {
  rows: { label: string; value: string }[];
  notes: string[];
}

export function fareView(fare: FareEstimate): FareView {
  const { pickupLegKm } = fare;
  const tripKm = fare.tripKm ?? fare.route?.distanceKm;
  const rows: FareView["rows"] = [];
  if (pickupLegKm === null) {
    rows.push({ label: "Driver to you", value: "added later" });
  } else if (pickupLegKm !== undefined) {
    rows.push({
      label: "Nearby c-trike to you",
      value: kmText(pickupLegKm, fare.pickupLegApproximate),
    });
  }
  if (tripKm !== undefined) {
    rows.push({ label: "Your trip", value: `${kmText(tripKm)} · about ${minutesText(minutesForKm(tripKm))}` });
  }
  rows.push({ label: "Fare estimate (cash)", value: peso(fare.fareAmount) });
  return {
    rows,
    notes:
      pickupLegKm === null
        ? [
            "No c-trike is online near you now. This is for your trip only. The driver's distance to you is added when one accepts.",
          ]
        : pickupLegKm === undefined
          ? []
          : [
              "Fixed when a driver accepts. It can change a little if a different driver takes the ride.",
            ],
  };
}

/**
 * The card while the fare loads: the lines it will have, so it has its height
 * already. `nearby`: how many c-trikes are near, null when the app does not know.
 */
export function loadingFareView(nearby: number | null): FareView {
  const { rows, notes } = fareView({ fareAmount: 0, tripKm: 0, pickupLegKm: nearby === 0 ? null : 0 });
  return { rows: rows.map(({ label }) => ({ label, value: "…" })), notes };
}

/** The main button. `fare` is the estimate on the screen, `loading` a first estimate on its way. */
export function bookButtonTitle(fare: FareEstimate | null, loading: boolean): string {
  if (fare) return `Book a ride · ${peso(fare.fareAmount)}`;
  return loading ? "Getting the fare…" : "Choose where to go";
}

/**
 * The price on the button and the driver distance that belongs to it, as sent
 * with the booking. The distance is null for a trip-only fare, and left out
 * when the server did not say (an older one).
 */
export function shownFare(
  fare: FareEstimate,
): Pick<CreateTripBody, "shownFareAmount" | "shownPickupLegKm"> {
  return {
    shownFareAmount: centavos(fare.fareAmount) / 100,
    ...(fare.pickupLegKm === undefined ? {} : { shownPickupLegKm: fare.pickupLegKm }),
  };
}

/** True when the passenger must see the new price before anything is booked. */
export function fareWentUp(shown: FareEstimate, fresh: FareEstimate): boolean {
  return centavos(fresh.fareAmount) > centavos(shown.fareAmount);
}

export function fareChangedMessage(amount: number): string {
  return `The fare changed to ${peso(amount)}. Tap Book again.`;
}
