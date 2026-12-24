import { getBestDriverLocations } from "./vehicles";

type Coordinate = { lat: number; lon: number };

function boundedNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function haversineMeters(a: Coordinate, b: Coordinate): number {
  const radiusM = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return radiusM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export async function verifyDriverProximity(
  driverId: string,
  target: Coordinate,
  phase: "pickup" | "dropoff",
): Promise<
  | { ok: true; distanceM?: number; source?: "iot_gps" | "smartphone_gps" }
  | { ok: false; code: string; message: string }
> {
  if (process.env.TRIP_PROXIMITY_ENFORCEMENT?.toLowerCase() !== "true") {
    return { ok: true };
  }
  const location = (await getBestDriverLocations([driverId])).get(driverId);
  if (!location) {
    return {
      ok: false,
      code: "DRIVER_LOCATION_REQUIRED",
      message: "A current GPS position is required. Turn on driver location and try again.",
    };
  }
  const maxAgeMs = boundedNumber(process.env.TRIP_LOCATION_MAX_AGE_MS, 180_000, 30_000, 15 * 60_000);
  if (location.capturedAt.getTime() < Date.now() - maxAgeMs) {
    return {
      ok: false,
      code: "DRIVER_LOCATION_STALE",
      message: "Your GPS position is stale. Wait for a location update and try again.",
    };
  }
  const distanceM = haversineMeters({ lat: location.lat, lon: location.lon }, target);
  const allowedM = phase === "pickup"
    ? boundedNumber(process.env.TRIP_PICKUP_RADIUS_M, 750, 100, 5_000)
    : boundedNumber(process.env.TRIP_DROPOFF_RADIUS_M, 1_500, 100, 10_000);
  if (distanceM > allowedM) {
    return {
      ok: false,
      code: phase === "pickup" ? "TOO_FAR_FROM_PICKUP" : "TOO_FAR_FROM_DROPOFF",
      message: `You are about ${Math.round(distanceM)} m from the ${phase} point. Move closer and try again.`,
    };
  }
  return { ok: true, distanceM, source: location.source };
}

/**
 * The passenger's push when the driver marks arrival. There is no pickup PIN:
 * the colour and plate are how they know it is the right c-trike.
 */
export function arrivedNotice(vehicle: { vehicleColor: string | null; plateNumber: string | null } | null | undefined): {
  title: string;
  body: string;
} {
  const plate = vehicle?.plateNumber?.trim();
  const look = plate ? [vehicle?.vehicleColor?.trim(), plate].filter(Boolean).join(" ") : null;
  return {
    title: "Your driver has arrived",
    body: look ? `Look for ${look}, then get in.` : "Check the plate and colour, then get in.",
  };
}
