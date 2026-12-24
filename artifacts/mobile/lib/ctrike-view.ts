/**
 * Pure helpers for the c-trike booking screens: the driver pop-up shown when
 * a c-trike pin is tapped, the "N c-trikes nearby" line and the trip titles
 * (searching, no driver, accepted). Generated types are imported as types
 * only, so it is unit tested with node:test.
 */
import type { NearbyDriver } from "@workspace/api-client-react";
import { peso } from "./fare-view";
import { distanceMeters } from "./terminal-pickup";

export const CTRIKE_NEARBY_RADIUS_KM = 10;
/** How often the "N c-trikes nearby" count refreshes while the screen is in front. */
export const CTRIKE_POLL_MS = 15_000;

/** Under a tapped c-trike: Book does not ask this driver. */
export const FIRST_DRIVER_NOTE =
  "The first available driver will take your ride. It may not be this one.";

/** Contract §2 leg fallback: straight-line metres × 1.3 at 20 km/h. */
const ROAD_FACTOR = 1.3;
const FALLBACK_SPEED_M_PER_S = 20_000 / 3600;

export interface CtrikePopupView {
  firstName: string;
  photoUrl: string | null;
  ratingText: string;
  plateText: string;
  colourText: string | null;
  distanceText: string;
  fareText: string | null;
  accessibilityLabel: string;
}

/** First whitespace token of the trimmed name, or null when the name is blank. */
function firstNameOf(fullName: string | null | undefined): string | null {
  const trimmed = fullName?.trim();
  if (!trimmed) return null;
  return trimmed.split(/\s+/)[0];
}

/** Metres rounded to 10 (never below 10) under 1 km, else km to one decimal. */
function distanceText(km: number): string {
  const m = Math.max(10, Math.round(km * 100) * 10);
  return m < 1000 ? `${m} m away` : `${km.toFixed(1)} km away`;
}

/**
 * GET /drivers/nearby sends the first name and a new-driver flag only, never
 * the full name or trip count (contract section 6, Privacy Notice). `fullName`
 * is read only when `firstName` is missing, for an older server.
 *
 * `estimate` is this driver's price for the pickup and trip on the screen;
 * without one (no destination, a failed answer, an older server) the pop-up
 * says the lowest fare.
 */
export function ctrikePopupView(
  driver: NearbyDriver,
  minimumFare: number | null | undefined,
  estimate?: NearbyDriver["fareEstimate"] | "loading",
): CtrikePopupView {
  const firstName =
    firstNameOf(driver.firstName) ?? firstNameOf(driver.fullName) ?? "C-trike driver";
  const isNew = driver.isNewDriver === true;
  const rating = driver.rating.toFixed(1);
  const plate = driver.plateNumber?.trim() || null;
  const colourText = driver.vehicleColor?.trim() || null;
  const distance = distanceText(driver.distanceKm);
  const fareText =
    estimate === "loading"
      ? "Getting the fare…"
      : estimate
        ? `About ${peso(estimate.fareAmount)} to your pickup and trip`
        : typeof minimumFare === "number" && Number.isFinite(minimumFare)
          ? `from ${peso(minimumFare)}`
          : null;
  const labelParts = [
    firstName,
    isNew ? "New driver" : `rating ${rating}`,
    plate ? `plate ${plate}` : "plate not set",
    colourText,
    distance,
    fareText,
  ];
  return {
    firstName,
    photoUrl: driver.avatarUrl ?? null,
    ratingText: isNew ? "New driver" : `${rating} ★`,
    plateText: plate ?? "Plate not set",
    colourText,
    distanceText: distance,
    fareText,
    accessibilityLabel: labelParts.filter((p): p is string => p != null).join(", "),
  };
}

export function ctrikeNearbyLabel(count: number): string {
  return `${count} c-trike${count === 1 ? "" : "s"} nearby`;
}

/** Takes Trip.requestedClass (always set at booking), never Trip.vehicleClass (null until a driver holds the offer). */
export function tripSearchingTitle(requestedClass: string | null | undefined): string {
  return requestedClass === "etrike" ? "Looking for a driver…" : "Finding a c-trike…";
}

/** Takes Trip.requestedClass, as tripSearchingTitle does. */
export function tripNoDriverTitle(requestedClass: string | null | undefined): string {
  return requestedClass === "etrike" ? "No driver available" : "No c-trike available";
}

/**
 * The no-driver notice under tripNoDriverTitle. Takes Trip.requestedClass:
 * Trip.vehicleClass is still null when no driver ever held the offer, which
 * made this say "trike" for a c-trike booking.
 */
export function tripNoDriverMessage(requestedClass: string | null | undefined): string {
  const noun = requestedClass === "etrike" ? "e-trike" : "c-trike";
  return `We couldn't find an available ${noun} nearby. Please try booking again in a little while.`;
}

/** Header subtitle naming the service; the assigned class, else the one booked. */
export function tripClassLabel(trip: {
  vehicleClass?: string | null;
  requestedClass?: string | null;
}): string | undefined {
  const cls = trip.vehicleClass ?? trip.requestedClass;
  if (cls === "etrike") return "E-trike";
  if (cls === "ctrike") return "C-trike";
  return undefined;
}

/** Driver-to-pickup seconds by the contract §2 leg fallback (no server ETA exists, ruling D-4). */
export function pickupEtaSeconds(
  driver: { lat: number; lon: number },
  pickup: { lat: number; lon: number },
): number {
  return (distanceMeters(driver, pickup) * ROAD_FACTOR) / FALLBACK_SPEED_M_PER_S;
}

export function tripAcceptedTitle(
  fullName: string | null | undefined,
  etaSeconds: number | null,
): string {
  const name = firstNameOf(fullName);
  const head = name ? `${name} accepted` : "Your driver accepted";
  if (typeof etaSeconds !== "number" || !Number.isFinite(etaSeconds)) return head;
  return `${head}, ${Math.max(1, Math.round(etaSeconds / 60))} min away`;
}
