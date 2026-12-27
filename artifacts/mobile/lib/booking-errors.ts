/**
 * Passenger-facing messages for the c-trike booking flow's server errors:
 * POST /trips/fare-estimate (the fare preview) and POST /trips (Book).
 * Plain TypeScript with no React Native imports so it can be unit tested with
 * node:test.
 *
 * What the server can answer (artifacts/api-server/src/routes/trips.ts):
 * - 400 `TRIP_TOO_SHORT`: the road route is under PILOT_MIN_TRIP_DISTANCE_KM
 *   (default 0.2 km); the message says "at least N km apart".
 * - 400 `OUTSIDE_PILOT_SERVICE_AREA` with `field` pickup or dropoff.
 * - 503 with no code: neither Google nor our own road service gives a road.
 * - 409 `activeTripId`: the passenger already has a ride (Book only).
 * - 409 `ETRIKE_HOP_ON`: an e-trike booking from an old app (Book only).
 * - 400 with no code: the request body failed validation.
 * - A network failure or an offline device.
 */
import { OFFLINE_ACTION_MESSAGE, isOfflineFailure } from "./offline-errors";

/** Shown in the fare slot when nothing better is known (the old wording). */
export const ROUTE_UNAVAILABLE = "Route unavailable";

export const PRICING_UNAVAILABLE_MESSAGE =
  "We can't get the fare right now. Try again in a minute.";

const DEFAULT_MIN_TRIP_M = 200;

interface ErrorBody {
  error?: unknown;
  code?: unknown;
  field?: unknown;
  activeTripId?: unknown;
}

/**
 * The JSON body of a failed request. The generated client's ApiError keeps it
 * in `data`; `response.data` is the older axios-style shape.
 */
function bodyOf(error: unknown): ErrorBody {
  const e = error as {
    data?: unknown;
    response?: { data?: unknown };
  } | null;
  const body = e?.data ?? e?.response?.data;
  return body && typeof body === "object" ? (body as ErrorBody) : {};
}

function statusOf(error: unknown): number | null {
  const e = error as { status?: unknown; response?: { status?: unknown } } | null;
  const status = e?.status ?? e?.response?.status;
  return typeof status === "number" ? status : null;
}

/** The server's machine-readable `code`, if any. */
export function bookingErrorCode(error: unknown): string | null {
  const code = bodyOf(error).code;
  return typeof code === "string" && code ? code : null;
}

/** The trip a 409 "already have an active booking" points to, if any. */
export function activeTripIdOf(error: unknown): number | null {
  const id = Number(bodyOf(error).activeTripId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function serverText(error: unknown): string | null {
  const text = bodyOf(error).error;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

/**
 * The minimum trip length in metres, read from the server's TRIP_TOO_SHORT
 * message ("... at least 0.2 km apart."), else the server default of 200 m.
 */
export function minTripMetres(error: unknown): number {
  const match = serverText(error)?.match(/at least\s+(\d+(?:\.\d+)?)\s*km/i);
  const km = match ? Number(match[1]) : NaN;
  if (!Number.isFinite(km) || km <= 0) return DEFAULT_MIN_TRIP_M;
  return Math.round(km * 1000);
}

function distanceText(metres: number): string {
  if (metres < 1000) return `${metres} m`;
  const km = Math.round(metres / 100) / 10;
  return `${km} km`;
}

/** "That's too close. Pick a drop-off at least 200 m away." */
export function tooCloseMessage(error: unknown): string {
  return `That's too close. Pick a drop-off at least ${distanceText(minTripMetres(error))} away.`;
}

function outsideAreaMessage(error: unknown): string {
  const field = bodyOf(error).field;
  if (field === "pickup") {
    return "Your pickup is outside the service area. Move the pickup pin.";
  }
  return "That drop-off is outside the service area. Pick a closer place.";
}

/**
 * The message for a failed fare preview, or null when the slot should keep
 * saying "Route unavailable" (an unknown or validation failure, as before).
 */
export function farePreviewErrorMessage(error: unknown): string | null {
  if (isOfflineFailure(error)) return OFFLINE_ACTION_MESSAGE;
  const code = bookingErrorCode(error);
  if (code === "TRIP_TOO_SHORT") return tooCloseMessage(error);
  if (code === "OUTSIDE_PILOT_SERVICE_AREA") return outsideAreaMessage(error);
  if (statusOf(error) === 429) return "Too many tries. Wait a minute, then try again.";
  if (statusOf(error) === 503) return PRICING_UNAVAILABLE_MESSAGE;
  return null;
}

/** False when the same two places will always fail: the passenger must move one. */
export function fareMayWorkLater(error: unknown): boolean {
  if (isOfflineFailure(error)) return true;
  const code = bookingErrorCode(error);
  return code !== "TRIP_TOO_SHORT" && code !== "OUTSIDE_PILOT_SERVICE_AREA";
}

/**
 * The message for a failed Book tap (the 409 with an active trip is handled
 * by the screen, which offers to open that trip).
 */
export function bookErrorMessage(
  error: unknown,
  fallback = "Unable to book a ride right now.",
): string {
  if (isOfflineFailure(error)) return OFFLINE_ACTION_MESSAGE;
  const code = bookingErrorCode(error);
  if (code === "TRIP_TOO_SHORT") return tooCloseMessage(error);
  if (code === "OUTSIDE_PILOT_SERVICE_AREA") return outsideAreaMessage(error);
  if (statusOf(error) === 503) {
    return "We can't get the fare right now, so no ride was booked. Try again in a minute.";
  }
  if (statusOf(error) === 409 && activeTripIdOf(error) !== null) {
    return "You already have a ride in progress.";
  }
  return serverText(error) ?? fallback;
}
