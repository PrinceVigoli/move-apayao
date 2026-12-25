/**
 * What a ride offer shows. Every number is the server's; nothing here works
 * out a fare or a distance. Kept free of React Native imports so it can be
 * unit tested with node:test.
 */
import type { DeclineTripBodyReason, Trip } from "@workspace/api-client-react";
import { formatKm, pesoA11yLabel, pesoText } from "./earnings-view";
import { fareWaiting, offerLegs } from "./old-server";

/** "1.4 km", "about 1.4 km" for a guess, "--" when it is not known. */
export function legText(km: number | null, approximate = false): string {
  if (km === null) return "--";
  if (km < 0.05) return "under 0.1 km";
  return `${approximate ? "about " : ""}${formatKm(km)}`;
}

export interface OfferTiles {
  toPickup: string;
  trip: string;
  fare: string;
  /** All three, spoken as one. */
  a11y: string;
}

export function offerTiles(
  trip: Pick<Trip, "pickupLegKm" | "pickupLegApproximate" | "distanceKm" | "fareAmount">,
): OfferTiles {
  const legs = offerLegs(trip);
  const toPickup = legText(legs.pickupKm, legs.approximate);
  const tripKm = legText(legs.tripKm);
  const spoken = (text: string) => (text === "--" ? "not known" : text);
  const fare = trip.fareAmount == null ? "not known" : pesoA11yLabel(trip.fareAmount);
  return {
    toPickup,
    trip: tripKm,
    fare: pesoText(trip.fareAmount),
    a11y: `To pickup, ${spoken(toPickup)}. Trip, ${spoken(tripKm)}. Fare, ${fare}.`,
  };
}

function peopleText(passengerCount: number | undefined): string {
  const people = passengerCount ?? 1;
  return `${people} ${people === 1 ? "passenger" : "passengers"}`;
}

export function offerPaymentText(passengerCount: number | undefined): string {
  return `Cash · ${peopleText(passengerCount)}`;
}

export interface TripPanelTexts {
  /** The FARE tile. */
  fare: string;
  fareA11y: string;
  /** The line under the passenger's name. */
  passenger: string;
  passengerA11y: string;
}

/** Every ride is paid in cash, so the word stands with the fare. */
export function tripPanelTexts(trip: Pick<Trip, "passengerCount" | "fareAmount">): TripPanelTexts {
  const people = peopleText(trip.passengerCount);
  if (trip.fareAmount == null) {
    return { fare: pesoText(null), fareA11y: "Fare, not known", passenger: people, passengerA11y: people };
  }
  const cash = `Cash ${pesoText(trip.fareAmount)}`;
  const spoken = `cash, ${pesoA11yLabel(trip.fareAmount)}`;
  return {
    fare: cash,
    fareA11y: `Fare, ${spoken}`,
    passenger: `${people} · ${cash}`,
    passengerA11y: `${people}, ${spoken}`,
  };
}

export const DECLINE_OPTIONS: readonly { reason: DeclineTripBodyReason; label: string }[] = [
  { reason: "too_far", label: "Too far" },
  { reason: "vehicle_issue", label: "Vehicle issue" },
  { reason: "other", label: "Other" },
];

/** How often the trip screen reads a live trip: faster while the passenger decides about the new fare. */
export function fareConfirmPollMs(trip: Pick<Trip, "fareConfirm"> | null | undefined): number {
  return fareWaiting(trip) ? 2000 : 5000;
}
