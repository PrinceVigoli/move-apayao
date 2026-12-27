/**
 * What other screens hand to the c-trike booking screen as route params:
 * - "Book again" on a trip: the same pickup, drop-off and passenger count;
 * - "Where to?" and "Go here by c-trike" on Home (parseBookingStart).
 * Pure (no React Native import) so it is unit tested with node:test.
 *
 * Route params are strings. `rebook` is a fresh key per tap, so the booking
 * screen applies each tap once, even for the same trip twice.
 */
import { PINNED_SPOT, cleanAddress } from "./place-label";

export interface RebookTrip {
  id: number;
  pickupLat: number;
  pickupLon: number;
  pickupAddress?: string | null;
  dropoffLat: number;
  dropoffLon: number;
  dropoffAddress?: string | null;
  passengerCount?: number | null;
  cancelReasonCode?: string | null;
}

export interface RebookParams {
  rebook: string;
  pickupLat: string;
  pickupLon: string;
  pickupLabel: string;
  dropoffLat: string;
  dropoffLon: string;
  dropoffLabel: string;
  passengers: string;
  /** The trip was cancelled for a wrong pickup: ask for it again. */
  wrongPickup?: "1";
}

export interface RebookPoint {
  latitude: number;
  longitude: number;
  label: string;
}

export interface Rebook {
  key: string;
  /** Null: the last one was wrong, so the passenger sets it again. */
  pickup: RebookPoint | null;
  dropoff: RebookPoint;
  passengerCount: number;
}

/** Same bounds as the booking screen's passenger stepper. */
export const MIN_PASSENGERS = 1;
export const MAX_PASSENGERS = 15;

function clampPassengers(n: unknown): number {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return MIN_PASSENGERS;
  return Math.min(MAX_PASSENGERS, Math.max(MIN_PASSENGERS, Math.round(v)));
}

/** The params for the c-trike booking screen. `nowMs` makes the key fresh. */
export function rebookParams(trip: RebookTrip, nowMs: number): RebookParams {
  return {
    rebook: `${trip.id}-${nowMs}`,
    pickupLat: String(trip.pickupLat),
    pickupLon: String(trip.pickupLon),
    pickupLabel: trip.pickupAddress?.trim() ?? "",
    dropoffLat: String(trip.dropoffLat),
    dropoffLon: String(trip.dropoffLon),
    dropoffLabel: trip.dropoffAddress?.trim() ?? "",
    passengers: String(clampPassengers(trip.passengerCount ?? MIN_PASSENGERS)),
    ...(trip.cancelReasonCode === "wrong_pickup" ? { wrongPickup: "1" as const } : {}),
  };
}

type RawParams = Record<string, string | string[] | undefined>;

function one(params: RawParams, name: string): string | undefined {
  const v = params[name];
  return Array.isArray(v) ? v[0] : v;
}

function coord(params: RawParams, name: string, limit: number): number | null {
  const raw = one(params, name);
  if (raw == null || raw.trim() === "") return null;
  const v = Number(raw);
  return Number.isFinite(v) && Math.abs(v) <= limit ? v : null;
}

function point(params: RawParams, prefix: "pickup" | "dropoff"): RebookPoint | null {
  const latitude = coord(params, `${prefix}Lat`, 90);
  const longitude = coord(params, `${prefix}Lon`, 180);
  if (latitude === null || longitude === null) return null;
  return { latitude, longitude, label: cleanAddress(one(params, `${prefix}Label`)) || PINNED_SPOT };
}

/** The trip to fill in, or null when the params carry none (or a bad one). */
export function parseRebookParams(params: RawParams): Rebook | null {
  const key = one(params, "rebook")?.trim();
  if (!key) return null;
  const pickup = point(params, "pickup");
  const dropoff = point(params, "dropoff");
  if (!pickup || !dropoff) return null;
  return {
    key,
    pickup: one(params, "wrongPickup") === "1" ? null : pickup,
    dropoff,
    passengerCount: clampPassengers(one(params, "passengers")),
  };
}

/**
 * The passenger's note for the driver of the ride that is booked again. It is
 * about one spot, so only while the pickup is still that one.
 */
export function noteToFillIn(
  note: { tripId: number; text: string } | null | undefined,
  rebook: Rebook | null,
  pickup: { latitude: number; longitude: number } | null,
): string {
  if (!note || !pickup || !rebook?.key.startsWith(`${note.tripId}-`)) return "";
  const same = rebook.pickup?.latitude === pickup.latitude && rebook.pickup.longitude === pickup.longitude;
  return same ? note.text : "";
}

export interface BookingStart {
  key: string;
  /** Open the destination field with the keyboard up. */
  focusDropoff: boolean;
  /** `label` is null for a spot on the map without a name. */
  destination: { latitude: number; longitude: number; label: string | null } | null;
}

/** What Home asked for, or null when the screen was opened plainly. */
export function parseBookingStart(params: RawParams): BookingStart | null {
  const latitude = coord(params, "destLat", 90);
  const longitude = coord(params, "destLon", 180);
  if (latitude !== null && longitude !== null) {
    return {
      key: one(params, "key")?.trim() || `${latitude},${longitude}`,
      focusDropoff: false,
      destination: { latitude, longitude, label: cleanAddress(one(params, "destLabel")) || null },
    };
  }
  if (one(params, "focus") !== "dropoff") return null;
  return { key: one(params, "key")?.trim() || "focus", focusDropoff: true, destination: null };
}
