/**
 * Ride offers in the C-trike app (review 2026-12-23, D1 and D10). A trip
 * with status "matched" is an offer to this driver; the server keeps it for
 * 20 s (terminal) or 30 s (nearest driver). Offers reach the app through a
 * trips poll mounted on every tab, which opens the full-screen offer
 * (/trip/<id>) by itself, once per trip, with a vibration.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

import { isOfflineFailure } from "./offline-errors";
import { offerSecondsLeft } from "./trike-home";

/** How often an online C-trike driver's trips are read for new offers. */
export const OFFER_POLL_MS = 3_000;

/** Plain words for an offer that ended before the driver answered it. */
export const OFFER_ENDED_TITLE = "Ride request ended";
export const OFFER_ENDED_MESSAGE = "This ride request has ended. Wait for the next one.";

/**
 * Vibration while an offer is on screen: buzz, pause, buzz, rest, repeated
 * by the caller until the screen closes or the offer ends. Milliseconds,
 * starting with a wait (react-native Vibration's Android pattern).
 */
export const OFFER_VIBRATION_PATTERN: readonly number[] = [0, 500, 300, 500, 1200];

/** Only the C-trike build gets ride offers; the LGU build (e-jeep, e-trike) never does. */
export function receivesRideOffers(variant: "ejeep" | "trike"): boolean {
  return variant === "trike";
}

type TripLike = {
  id: number;
  status: string;
  offerExpiresAt?: string | null;
  matchedAt?: string | null;
};

/**
 * The offer to open: the first "matched" trip whose countdown has not run
 * out. A list read before an offer ended (kept in the cache) does not open
 * a screen that would close again at once.
 */
export function liveOffer<T extends TripLike>(
  trips: readonly T[] | undefined,
  now: number,
): T | undefined {
  return trips?.find((trip) => trip.status === "matched" && offerSecondsLeft(trip, now) > 0);
}

/**
 * Remembers which offers were already opened, so each trip id opens by
 * itself only once: not again after the driver declines it or goes back.
 */
export class OfferAutoOpen {
  private readonly opened = new Set<number>();

  /**
   * True when the offer should open now. `showing` is true when the offer
   * screen for this trip is already on screen (opened from the Home card):
   * it counts as opened.
   */
  take(input: { online: boolean; offerId: number | undefined; showing: boolean }): boolean {
    const { online, offerId, showing } = input;
    if (!online || offerId === undefined) return false;
    if (this.opened.has(offerId)) return false;
    this.opened.add(offerId);
    return !showing;
  }
}

/** One per app session; the watcher can remount without opening an offer twice. */
export const offerAutoOpen = new OfferAutoOpen();

/** The path of the offer screen for a trip, as expo-router reports it. */
export function offerPath(tripId: number): string {
  return `/trip/${tripId}`;
}

/**
 * Whether an accept or decline failed because the offer is gone (expired,
 * taken back, or given to another driver), rather than for lack of signal
 * or another reason. The server answers 400 "Trip not available to accept"
 * (or "... to decline"); 404 and 409 mean the same.
 */
export function isOfferGoneError(error: unknown): boolean {
  if (isOfflineFailure(error)) return false;
  const e = error as { status?: unknown; data?: { error?: unknown } | null; message?: unknown } | null;
  const status = typeof e?.status === "number" ? e.status : null;
  if (status === 404 || status === 409) return true;
  if (status !== 400) return false;
  const text = typeof e?.data?.error === "string" ? e.data.error : typeof e?.message === "string" ? e.message : "";
  return /not available/i.test(text);
}

/**
 * Whether the offer on screen has ended. `wasOffer`: this screen showed the
 * trip as an offer to this driver. It ends when the countdown reaches 0,
 * when the trip is no longer this driver's offer (the server let it go to
 * another driver, so reading it is refused), or when it was cancelled or
 * released before the driver accepted.
 */
export function offerEnded(input: {
  wasOffer: boolean;
  status: string | undefined;
  secondsLeft: number;
  /** HTTP status of the last failed read of the trip, if it failed. */
  readErrorStatus: number | null;
}): boolean {
  if (!input.wasOffer) return false;
  if (input.readErrorStatus === 403 || input.readErrorStatus === 404) return true;
  if (input.status === undefined) return false;
  if (input.status === "matched") return input.secondsLeft <= 0;
  // Accepted (or further on) is the driver's own trip: not an ended offer.
  return !["accepted", "arrived", "in_progress", "completed"].includes(input.status ?? "");
}
