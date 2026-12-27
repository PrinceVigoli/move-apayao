import { firstNameOf } from "./trip-share";

/** One driver row as GET /drivers/nearby reads it (profile + user). */
export type NearbyDriverRow = {
  userId: string;
  vehicleType: string;
  serviceClass: string;
  vehicleColor: string | null;
  plateNumber: string | null;
  isAvailable: boolean;
  currentLat: number | null;
  currentLon: number | null;
  rating: number;
  totalTrips: number;
  fullName: string | null;
  avatarUrl: string | null;
};

/** What the ride would cost with this driver: their road to the pickup plus the trip. */
export type NearbyFareEstimate = {
  fareAmount: number;
  pickupLegKm: number;
  /** The leg is a guess from the straight line; screens say "about". */
  approximate: boolean;
};

export type NearbyDriverView = Omit<NearbyDriverRow, "totalTrips" | "fullName"> & {
  firstName: string | null;
  /** Deprecated alias of `firstName`, kept for installed v6 passenger apps (map-pin label). */
  fullName: string | null;
  isNewDriver: boolean;
  distanceKm: number;
  /** Null while the passenger has no destination, or this driver has no fresh position. */
  fareEstimate: NearbyFareEstimate | null;
};

/**
 * What a passenger sees of a nearby c-trike before any booking: the Privacy
 * Notice promises the driver's first name, photo, rating and plate, so the
 * full name and the trip count never leave the server here (owner decision
 * 2026-12-23). Other endpoints (the passenger's accepted trip, admin, the
 * driver's own profile) are unchanged.
 */
export function nearbyDriverView(
  row: NearbyDriverRow,
  distanceKm: number,
  fareEstimate: NearbyFareEstimate | null = null,
): NearbyDriverView {
  const { totalTrips, fullName, ...rest } = row;
  const firstName = firstNameOf(fullName);
  return { ...rest, firstName, fullName: firstName, isNewDriver: totalTrips === 0, distanceKm, fareEstimate };
}
