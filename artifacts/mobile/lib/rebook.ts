/**
 * "Book again" after a c-trike trip ended with no driver: the trip screen
 * sends the same pickup, drop-off and passenger count to the c-trike booking
 * screen as route params, and the booking screen fills them in. Pure (no
 * React Native import) so it is unit tested with node:test.
 *
 * Route params are strings. `rebook` is a fresh key per tap, so the booking
 * screen applies each tap once, even for the same trip twice.
 */

export interface RebookTrip {
  id: number;
  pickupLat: number;
  pickupLon: number;
  pickupAddress?: string | null;
  dropoffLat: number;
  dropoffLon: number;
  dropoffAddress?: string | null;
  passengerCount?: number | null;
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
}

export interface RebookPoint {
  latitude: number;
  longitude: number;
  label: string;
}

export interface Rebook {
  key: string;
  pickup: RebookPoint;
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
  const label =
    one(params, `${prefix}Label`)?.trim() ||
    `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
  return { latitude, longitude, label };
}

/** The trip to fill in, or null when the params carry none (or a bad one). */
export function parseRebookParams(params: RawParams): Rebook | null {
  const key = one(params, "rebook")?.trim();
  if (!key) return null;
  const pickup = point(params, "pickup");
  const dropoff = point(params, "dropoff");
  if (!pickup || !dropoff) return null;
  return { key, pickup, dropoff, passengerCount: clampPassengers(one(params, "passengers")) };
}
