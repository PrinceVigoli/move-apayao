import { createHash, randomBytes } from "node:crypto";
import type { Trip } from "@workspace/db";
import { POSITION_VISIBLE, SHAREABLE, TERMINAL } from "./trip-status";

/**
 * Part 21: passenger trip share links. Pure helpers; the database side is
 * lib/trip-share-db.ts and the routes are routes/trip-share.ts.
 *
 * A link ends at the earlier of 6 hours after it was made and 30 minutes
 * after the trip ends. Both are computed at read time from the trip row
 * (A10): nothing is written when the trip ends.
 */

export const SHARE_LINK_TTL_MS = 6 * 60 * 60_000;
export const SHARE_AFTER_END_MS = 30 * 60_000;
export const SHARE_TOKEN_BYTES = 32;

/** The one 404 body for unknown, expired, revoked and malformed tokens. */
export const SHARE_ENDED_BODY = Object.freeze({ error: "This trip link has ended." });

/** 409 when the trip is not in SHAREABLE (C1: from accepted only). */
export const SHARE_NOT_SHAREABLE_BODY = Object.freeze({
  error: "You can share a trip once a driver is on the way.",
  code: "TRIP_NOT_SHAREABLE",
});

/** 503 when PUBLIC_SITE_ORIGIN is not configured: no link can be built. */
export const SHARE_UNAVAILABLE_BODY = Object.freeze({
  error: "Trip sharing is not available right now.",
  code: "SHARE_UNAVAILABLE",
});

export type ShareTrip = Pick<
  Trip,
  | "status"
  | "pickupLat"
  | "pickupLon"
  | "pickupAddress"
  | "dropoffLat"
  | "dropoffLon"
  | "dropoffAddress"
  | "vehicleClass"
  | "createdAt"
  | "matchedAt"
  | "acceptedAt"
  | "arrivedAt"
  | "startedAt"
  | "completedAt"
  | "cancelledAt"
>;

const includes = (set: readonly string[], status: string) => set.includes(status);

export function canShareTrip(status: string): boolean {
  return includes(SHAREABLE, status);
}

/**
 * When a link made at `createdAt` stops working:
 * min(createdAt + 6 h, (completedAt ?? cancelledAt) + 30 min).
 * Only a finished trip (TERMINAL) has an end; a finished trip with no end
 * time recorded has already ended (fail closed).
 */
export function shareExpiry(
  trip: Pick<ShareTrip, "status" | "completedAt" | "cancelledAt">,
  createdAt: Date,
): Date {
  const cap = createdAt.getTime() + SHARE_LINK_TTL_MS;
  if (!includes(TERMINAL, trip.status)) return new Date(cap);
  const endedAt = trip.status === "completed" ? trip.completedAt : trip.cancelledAt;
  if (!endedAt) return new Date(createdAt.getTime());
  return new Date(Math.min(cap, endedAt.getTime() + SHARE_AFTER_END_MS));
}

export function isShareLinkLive(
  link: { createdAt: Date; revokedAt: Date | null },
  trip: Pick<ShareTrip, "status" | "completedAt" | "cancelledAt">,
  now: Date,
): boolean {
  if (link.revokedAt) return false;
  return now.getTime() < shareExpiry(trip, link.createdAt).getTime();
}

// ---- tokens ---------------------------------------------------------------

/** SHA-256 hex of the raw token. The only form that is stored or looked up. */
export function hashShareToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newShareToken(): { token: string; tokenHash: string } {
  const token = randomBytes(SHARE_TOKEN_BYTES).toString("base64url");
  return { token, tokenHash: hashShareToken(token) };
}

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** 32 bytes as unpadded base64url is exactly 43 characters. */
export function isShareTokenFormat(value: unknown): value is string {
  return typeof value === "string" && TOKEN_FORMAT.test(value);
}

/**
 * Rate-limit key for the public read: per IP and per token. The token is
 * hashed (and shortened) so the raw capability never reaches Redis.
 */
export function publicShareRateKey(ip: string | undefined, token: string): string {
  return `${ip ?? "unknown"}:${hashShareToken(token).slice(0, 32)}`;
}

// ---- URL --------------------------------------------------------------------

/**
 * PUBLIC_SITE_ORIGIN, normalised to a bare origin (scheme + host + port).
 * Anything with a path, query, credentials or a non-http scheme is treated as
 * unset, so a typo disables sharing instead of sending families to a wrong URL.
 */
export function parsePublicSiteOrigin(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  return url.origin;
}

export function shareUrl(origin: string, token: string): string {
  return `${origin}/t/${token}`;
}

const SHARE_PATH_TOKEN = /(\/public\/trip-share\/)[^/?#]*/gi;

/**
 * A request path safe to log (review I1): the query string is dropped and the
 * share token segment becomes `:token`, matched case-insensitively like Express
 * routing. The token is the whole capability, so it never reaches a log line.
 */
export function redactLogPath(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  return url.split("?")[0]!.split("#")[0]!.replace(SHARE_PATH_TOKEN, "$1:token");
}

/** The public read's path at the app level, where CORS switches to PUBLIC_SITE_ORIGIN only. */
export function isPublicTripSharePath(path: string): boolean {
  return path.startsWith("/api/public/trip-share/");
}

// ---- public view --------------------------------------------------------------

export type PublicShareStatus = "finding_driver" | "on_the_way" | "arrived" | "on_trip" | "completed" | "cancelled";

export const PUBLIC_SHARE_STATUS_TEXT: Readonly<Record<PublicShareStatus, string>> = Object.freeze({
  finding_driver: "Finding a driver",
  on_the_way: "Driver on the way",
  arrived: "Driver has arrived",
  on_trip: "On the trip",
  completed: "Trip completed",
  cancelled: "Trip cancelled",
});

/** Every trip status maps; `completing` is never committed but maps safely. */
const STATUS_MAP: Readonly<Record<string, PublicShareStatus>> = Object.freeze({
  requested: "finding_driver",
  matched: "finding_driver",
  accepted: "on_the_way",
  arrived: "arrived",
  in_progress: "on_trip",
  completing: "on_trip",
  completed: "completed",
  cancelled: "cancelled",
});

const CLASS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  etrike: "E-Trike",
  ctrike: "C-Trike",
});

export type ShareDriver = { fullName: string | null; vehicleClass: string | null; plate: string | null };
/** `capturedAt` null: the fix has no stored time, so its age is unknown (review M3). */
export type SharePosition = { lat: number; lon: number; headingDegrees: number | null; capturedAt: Date | null };

export type PublicTripView = {
  status: PublicShareStatus;
  statusText: string;
  ended: boolean;
  passengerFirstName: string | null;
  driver: { name: string | null; vehicleClass: string | null; vehicleClassLabel: string | null; plate: string | null } | null;
  pickup: { label: string | null; lat: number; lon: number };
  dropoff: { label: string | null; lat: number; lon: number };
  /** `ageSeconds` null = unknown age; the page treats it like an old fix (the delay warning). */
  vehicle: { lat: number; lon: number; heading: number | null; ageSeconds: number | null } | null;
  updatedAt: string;
};

function nameParts(fullName: string | null | undefined): string[] {
  return (fullName ?? "").trim().split(/\s+/).filter(Boolean);
}

export function firstNameOf(fullName: string | null | undefined): string | null {
  return nameParts(fullName)[0] ?? null;
}

/** "Juan Dela Cruz" -> "Juan C."; a single name stays as it is. */
export function firstNameLastInitial(fullName: string | null | undefined): string | null {
  const parts = nameParts(fullName);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  return `${parts[0]} ${parts[parts.length - 1]![0]!.toUpperCase()}.`;
}

/**
 * The public page's whole view of a shared trip. Built field by field from an
 * allow-list, so nothing the caller holds (ids, phones, emails, fare, rating,
 * photo, pickup code) can leak. The vehicle position is included only while
 * the status is POSITION_VISIBLE, and the driver only once one accepted.
 */
export function publicTripView(
  trip: ShareTrip,
  driver: ShareDriver | null,
  position: SharePosition | null,
  context: { passenger: { fullName: string | null }; now: Date },
): PublicTripView {
  const status: PublicShareStatus | undefined = STATUS_MAP[trip.status];
  const known = status !== undefined;
  const publicStatus = status ?? "finding_driver";
  const showDriver = known && driver !== null && (includes(POSITION_VISIBLE, trip.status) || includes(TERMINAL, trip.status));
  const showPosition = known && position !== null && includes(POSITION_VISIBLE, trip.status);
  const vehicleClass = trip.vehicleClass ?? driver?.vehicleClass ?? null;

  const events = [trip.createdAt, trip.matchedAt, trip.acceptedAt, trip.arrivedAt, trip.startedAt, trip.completedAt, trip.cancelledAt];
  if (showPosition && position!.capturedAt) events.push(position!.capturedAt);
  const updatedAt = Math.max(...events.filter((d): d is Date => d instanceof Date).map((d) => d.getTime()));

  return {
    status: publicStatus,
    statusText: PUBLIC_SHARE_STATUS_TEXT[publicStatus],
    ended: includes(TERMINAL, trip.status),
    passengerFirstName: firstNameOf(context.passenger.fullName),
    driver: showDriver
      ? {
          name: firstNameLastInitial(driver!.fullName),
          vehicleClass: vehicleClass && CLASS_LABELS[vehicleClass] ? vehicleClass : null,
          vehicleClassLabel: vehicleClass ? (CLASS_LABELS[vehicleClass] ?? null) : null,
          plate: driver!.plate?.trim() || null,
        }
      : null,
    pickup: { label: trip.pickupAddress?.trim() || null, lat: trip.pickupLat, lon: trip.pickupLon },
    dropoff: { label: trip.dropoffAddress?.trim() || null, lat: trip.dropoffLat, lon: trip.dropoffLon },
    vehicle: showPosition
      ? {
          lat: position!.lat,
          lon: position!.lon,
          heading: position!.headingDegrees ?? null,
          ageSeconds: position!.capturedAt
            ? Math.max(0, Math.floor((context.now.getTime() - position!.capturedAt.getTime()) / 1000))
            : null,
        }
      : null,
    updatedAt: new Date(updatedAt).toISOString(),
  };
}
