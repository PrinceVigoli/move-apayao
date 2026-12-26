/**
 * What the passenger's trip screen says at each step of a c-trike ride:
 * title, fare words, driver, buttons. Pure, so it is unit tested with
 * node:test.
 *
 * Until a driver has accepted, nothing here names one, even when the answer
 * holds a driver (an older server, or a copy the phone saved).
 */
import type { Trip, TripDriver } from "@workspace/api-client-react";
import { cancelledTripNotice } from "./cancel-reasons";
import { tripClassLabel, tripSearchingTitle } from "./ctrike-view";
import { kmText, peso } from "./fare-view";
import { offerOut } from "./old-server";
import { cleanAddress } from "./place-label";
import { hasSearchTime } from "./search-time";

export type TripStage = "searching" | "offered" | "accepted" | "arrived" | "riding" | "completed" | "cancelled";

type StageFields = Pick<Trip, "status" | "offerPending">;

export function tripStage(trip: StageFields): TripStage {
  if (offerOut(trip)) return "offered";
  switch (trip.status) {
    case "accepted":
    case "arrived":
    case "completed":
    case "cancelled":
      return trip.status;
    case "in_progress":
    case "completing":
      return "riding";
    default:
      return "searching";
  }
}

const WITH_DRIVER: readonly TripStage[] = ["accepted", "arrived", "riding"];

/** Pesos without ".00"; a dash when the fare is not known. */
export function fareText(amount: number | null | undefined): string {
  return typeof amount === "number" && Number.isFinite(amount) ? peso(amount) : "—";
}

/** A ride that was already on the road may have been paid, so nothing is promised then. */
function noCharge(trip: Pick<Trip, "cancelStage">): boolean {
  return trip.cancelStage !== "in_progress";
}

/** The fare in the trip history. */
export function tripListFare(
  trip: StageFields & Pick<Trip, "fareAmount" | "estimatedFareAmount" | "cancelStage">,
): string {
  const stage = tripStage(trip);
  if (stage === "cancelled") return noCharge(trip) ? "No charge" : "—";
  if (stage === "searching" || stage === "offered") {
    const estimate = trip.estimatedFareAmount ?? trip.fareAmount;
    return estimate == null ? fareText(null) : `Estimate ${fareText(estimate)}`;
  }
  return fareText(trip.fareAmount);
}

const COLOURS: Record<string, string> = {
  red: "#C62828",
  maroon: "#7B1E2B",
  orange: "#EF6C00",
  yellow: "#FBC02D",
  gold: "#C9A227",
  green: "#2E7D32",
  blue: "#1E63C4",
  navy: "#1B2A4E",
  violet: "#7B3FA0",
  purple: "#7B3FA0",
  pink: "#E57399",
  brown: "#6D4C41",
  black: "#1A1A1A",
  gray: "#8A8F94",
  grey: "#8A8F94",
  silver: "#BFC4C9",
  white: "#FFFFFF",
};

/** A colour to show beside the word, or null when the word is not one known colour. */
export function colourSwatch(word: string | null | undefined): string | null {
  const known = (word ?? "").toLowerCase().split(/[^a-z]+/).filter((part) => part in COLOURS);
  return known.length === 1 ? COLOURS[known[0]!]! : null;
}

/** "A B C 1 2 3", so a screen reader does not say the plate as a word. */
export function spokenPlate(plate: string): string {
  return plate.replace(/[^A-Za-z0-9]/g, "").split("").join(" ");
}

export interface TripDriverView {
  name: string;
  /** For short words such as "Message Ramon"; null when there is no name. */
  firstName: string | null;
  /** "★ 4.9 · 12 trips", or "New driver". */
  ratingText: string;
  plate: string | null;
  colour: string | null;
  swatch: string | null;
  /** "Blue c-trike · ABC 123" */
  vehicleText: string;
  /** Only while the ride is on. */
  phone: string | null;
}

/** "New driver" instead of a rating nobody gave yet. */
export function driverRatingText(driver: Pick<TripDriver, "rating" | "totalTrips">): string {
  if (!driver.totalTrips || !driver.rating) return "New driver";
  return `★ ${driver.rating.toFixed(1)} · ${driver.totalTrips} ${driver.totalTrips === 1 ? "trip" : "trips"}`;
}

/** The driver, once one has accepted; null before that. */
export function acceptedDriver(
  trip: StageFields & Pick<Trip, "acceptedAt" | "vehicleClass" | "requestedClass">,
  driver: TripDriver | null | undefined,
): TripDriverView | null {
  const stage = tripStage(trip);
  if (!driver || stage === "searching" || stage === "offered") return null;
  if (stage === "cancelled" && !trip.acceptedAt) return null;
  const plate = driver.plateNumber?.trim() || null;
  const colour = driver.vehicleColor?.trim() || null;
  const vehicle = tripClassLabel(trip) ?? "C-trike";
  const name = driver.fullName?.trim() || null;
  return {
    name: name ?? "Your driver",
    firstName: name && name.split(/\s+/)[0]!,
    ratingText: driverRatingText(driver),
    plate,
    colour,
    swatch: colourSwatch(colour),
    vehicleText: `${colour ? `${colour} ${vehicle.toLowerCase()}` : vehicle} · ${plate ?? "Plate not set"}`,
    phone: WITH_DRIVER.includes(stage) ? driver.phone?.trim() || null : null,
  };
}

export interface TripScreenView {
  stage: TripStage;
  title: string;
  lines: string[];
  driver: TripDriverView | null;
  fare: { label: string; value: string } | null;
  distances: { label: string; value: string }[];
  /** A driver is on the way or driving: the live map can be opened. */
  canTrack: boolean;
  cancelLabel: "Cancel request" | "Cancel ride" | null;
  /** `second`: shown, but not as the main button. */
  bookAgain: "main" | "second" | null;
}

/** `etaSeconds`: the driver's time to the pickup, when their position is known. */
export function tripScreenView(
  trip: Trip,
  driver: TripDriver | null | undefined,
  etaSeconds: number | null = null,
): TripScreenView {
  const stage = tripStage(trip);
  const shown = acceptedDriver(trip, driver);
  const withDriver = WITH_DRIVER.includes(stage);
  const vehicle = (tripClassLabel(trip) ?? "C-trike").toLowerCase();

  const distances: TripScreenView["distances"] = [];
  if ((withDriver || stage === "completed") && typeof trip.pickupLegKm === "number") {
    distances.push({ label: "Driver to you", value: kmText(trip.pickupLegKm, trip.pickupLegApproximate) });
  }
  if (typeof trip.distanceKm === "number") {
    distances.push({ label: "Your trip", value: kmText(trip.distanceKm) });
  }

  const isEtrike = (trip.requestedClass ?? trip.vehicleClass) === "etrike";
  const view: TripScreenView = {
    stage,
    title: tripSearchingTitle(trip.requestedClass),
    // How long we search stands under the title by itself (components/SearchTime).
    lines: hasSearchTime(trip) ? [] : ["We keep searching for up to 5 minutes as drivers come online nearby."],
    driver: shown,
    fare: { label: "Fare estimate", value: fareText(trip.estimatedFareAmount ?? trip.fareAmount) },
    distances,
    canTrack: withDriver && !!trip.driverId,
    cancelLabel: "Cancel request",
    bookAgain: null,
  };

  switch (stage) {
    case "searching":
      return view;
    case "offered":
      return {
        ...view,
        title: "Waiting for a driver to accept…",
        lines: [`We've sent your ride to a nearby ${isEtrike ? "e-trike" : "c-trike"}.`],
      };
    case "accepted":
      return {
        ...view,
        title: `${shown?.firstName ?? "Your driver"} is on the way`,
        lines: [
          ...(etaSeconds !== null && Number.isFinite(etaSeconds)
            ? [`${Math.max(1, Math.round(etaSeconds / 60))} min away`]
            : []),
          ...(trip.fareConfirm?.status === "kept"
            ? [`The fare is ${fareText(trip.fareAmount)}. A driver came from farther away.`]
            : []),
        ],
        fare: { label: "Fare, pay cash to the driver", value: fareText(trip.fareAmount) },
        cancelLabel: "Cancel ride",
      };
    case "arrived":
      return {
        ...view,
        title: `Your ${vehicle} is here`,
        lines: [
          shown && !shown.plate
            ? "Plate not set. Ask the driver's name first."
            : "Check the plate before you get in.",
        ],
        fare: { label: "Fare (cash)", value: fareText(trip.fareAmount) },
        cancelLabel: "Cancel ride",
      };
    case "riding":
      return {
        ...view,
        title: `On the way to ${cleanAddress(trip.dropoffAddress) || "your destination"}`,
        lines: [],
        fare: { label: "Fare, pay cash to the driver", value: fareText(trip.fareAmount) },
        cancelLabel: null,
      };
    case "completed":
      return {
        ...view,
        title: "Ride finished",
        lines: [],
        fare: { label: "Total fare, paid in cash", value: fareText(trip.fareAmount) },
        cancelLabel: null,
        bookAgain: isEtrike ? null : "second",
      };
    case "cancelled":
      return {
        ...view,
        title: "Ride cancelled",
        lines: [cancelledTripNotice(trip) ?? "", ...(noCharge(trip) ? ["No charge"] : [])],
        fare: null,
        cancelLabel: null,
        bookAgain: isEtrike ? null : trip.cancelReasonCode === "safety_concern" ? "second" : "main",
      };
  }
}

/**
 * The trip with a newer status from the live stream. The stream does not say
 * from when a ride was cancelled, so until the trip itself does, nothing is
 * said about a charge: the same as for a ride that had begun.
 */
export function withNewerStatus<T extends Pick<Trip, "status" | "cancelStage">>(trip: T, status: Trip["status"]): T {
  if (trip.status === status) return trip;
  return { ...trip, status, ...(status === "cancelled" ? { cancelStage: "in_progress" } : {}) };
}

/** How often the trip is asked again; false when it is over. */
export function tripPollMs(
  trip: (StageFields & Pick<Trip, "fareConfirm">) | null | undefined,
): number | false {
  if (!trip) return false;
  const stage = tripStage(trip);
  if (stage === "completed" || stage === "cancelled") return false;
  return stage === "searching" || stage === "offered" || trip.fareConfirm?.status === "pending" ? 3_000 : 5_000;
}

/** The server has a rating for this ride already: the answer to the first try was lost. */
export function alreadyRated(error: unknown): boolean {
  return (error as { status?: unknown } | null | undefined)?.status === 409;
}
