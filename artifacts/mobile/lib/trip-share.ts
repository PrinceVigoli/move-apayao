/**
 * Passenger trip sharing (Part 21, C1, A10, rule 16). Pure helpers for the
 * "Share trip" control on the trike tracking screen.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 *
 * Privacy: the share URL is never stored. It lives only in the create
 * mutation's result long enough to hand it to the OS share sheet. The status
 * query (`GET /api/trips/:id/share`) holds only `{ active, expiresAt }`, and
 * no `/share` path is in the persist allowlist (`query-persist-rules.ts`).
 */

import { offlineAwareErrorMessage } from "./offline-errors";

/**
 * Statuses a share link may be created in. Mirrors `SHAREABLE` in the API
 * server's `lib/trip-status.ts` (C1 overrides Part 21's `matched`: a driver
 * must have accepted).
 */
export const SHAREABLE = ["accepted", "arrived", "in_progress"] as const;

/** Finished trips. Mirrors `TERMINAL` in the server's `lib/trip-status.ts`. */
export const TERMINAL = ["completed", "cancelled"] as const;

/** Trike classes. E-jeep runs are not shared in v1 (Part 21 scope). */
export const TRIKE_CLASSES = ["etrike", "ctrike"] as const;

export const SHARE_FIRST_USE_NOTE =
  "Anyone with this link can see your trike's location until 30 minutes after your trip ends.";

export const SHARE_ACTIVE_LABEL = "Sharing with a link";
export const SHARE_STOP_LABEL = "Stop sharing";

export const SHARE_UNAVAILABLE_MESSAGE =
  "Trip sharing isn't available right now. Please try again later.";

export const SHARE_AGAIN_WARNING =
  "This makes a new link. The link you sent before will stop working, so send the new one to everyone who should follow your ride.";

const includes = (set: readonly string[], value: string | null | undefined): boolean =>
  typeof value === "string" && set.includes(value);

export function isTrikeClass(vehicleClass: string | null | undefined): boolean {
  return includes(TRIKE_CLASSES, vehicleClass);
}

export function isTripEnded(status: string | null | undefined): boolean {
  return includes(TERMINAL, status);
}

/** A link may be created: a trike trip that a driver has accepted and that has not ended. */
export function canShare(status: string | null | undefined, vehicleClass: string | null | undefined): boolean {
  return isTrikeClass(vehicleClass) && includes(SHAREABLE, status);
}

/** The message handed to the OS share sheet (Part 21 copy, verbatim). */
export function shareMessage(url: string): string {
  return `Follow my MOVE Apayao trike ride live: ${url}`;
}

/** AsyncStorage key for "the first-use note was accepted" (per account). */
export function firstUseNoteKey(userId: string): string {
  return `moveapayao.tripShareNoteSeen.v1:${userId}`;
}

export interface ShareStatusLike {
  active: boolean;
  expiresAt: string | null;
}

export interface ShareUiInput {
  /** The trip status to act on (live SSE status first, then the trip query). */
  status: string | null | undefined;
  /** `trip.vehicleClass`: the class of the assigned driver. */
  vehicleClass: string | null | undefined;
  /** The trip status was fetched or streamed this app session (rule 16). */
  tripFresh: boolean;
  /** Share status from `GET /trips/:id/share`, if it has loaded. */
  share: ShareStatusLike | null | undefined;
  /** The share status request has finished this session (success or error). */
  shareSettled: boolean;
  nowMs: number;
}

export type ShareUiState =
  /** Not a trike trip, or nothing to offer (not shareable and no live link). */
  | { kind: "hidden" }
  /** Only saved data: reconnect before sharing (rule 16). */
  | { kind: "reconnect" }
  /** Waiting for the share status, so a tap can't rotate a link unknowingly. */
  | { kind: "checking" }
  /** "Share trip". */
  | { kind: "ready" }
  /** "Sharing with a link · Stop sharing", plus "Share again" while still shareable. */
  | { kind: "active"; expiresAt: string | null; canShareAgain: boolean };

function linkIsLive(share: ShareStatusLike | null | undefined, nowMs: number): boolean {
  if (!share?.active) return false;
  if (share.expiresAt == null) return true;
  const end = Date.parse(share.expiresAt);
  return Number.isNaN(end) || end > nowMs;
}

/** What the share control shows. */
export function shareUiState(input: ShareUiInput): ShareUiState {
  const { status, vehicleClass, tripFresh, share, shareSettled, nowMs } = input;
  if (!isTrikeClass(vehicleClass)) return { kind: "hidden" };
  const shareable = canShare(status, vehicleClass);
  if (linkIsLive(share, nowMs)) {
    return {
      kind: "active",
      expiresAt: share?.expiresAt ?? null,
      canShareAgain: shareable && tripFresh,
    };
  }
  if (!shareable) return { kind: "hidden" };
  if (!tripFresh) return { kind: "reconnect" };
  if (!shareSettled) return { kind: "checking" };
  return { kind: "ready" };
}

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000; // Asia/Manila is UTC+8 with no DST.

/** "3:45 PM" in Manila time, or null for a bad timestamp. */
export function formatManilaClock(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms + MANILA_OFFSET_MS);
  const h24 = d.getUTCHours();
  const minutes = String(d.getUTCMinutes()).padStart(2, "0");
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${minutes} ${h24 < 12 ? "AM" : "PM"}`;
}

/**
 * When the live link stops working. While the trip runs `expiresAt` is the
 * 6-hour cap; once it ends the server returns the real end (30 min after).
 */
export function shareExpiryLabel(
  expiresAt: string | null | undefined,
  status: string | null | undefined,
): string | null {
  const clock = formatManilaClock(expiresAt);
  if (!clock) return null;
  if (isTripEnded(status)) return `The link stops working at ${clock}.`;
  return `The link stops working 30 minutes after your trip ends (by ${clock} at the latest).`;
}

interface ShareErrorLike {
  status?: unknown;
  data?: { code?: unknown; error?: unknown } | null;
}

/** The message to show when creating or stopping a link fails. */
export function shareErrorMessage(error: unknown): string {
  const e = (error ?? null) as ShareErrorLike | null;
  if (e?.data?.code === "SHARE_UNAVAILABLE" || e?.status === 503) return SHARE_UNAVAILABLE_MESSAGE;
  return offlineAwareErrorMessage(error, "Couldn't update trip sharing. Please try again.");
}
