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
import { serverOfferSeconds } from "./old-server";
import { LEGACY_OFFER_TTL_MS, offerSecondsLeft } from "./trike-home";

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

type OfferTimes = {
  id: number;
  offerExpiresAt?: string | null;
  matchedAt?: string | null;
  /** Release 2 servers (lib/old-server.ts serverOfferSeconds). */
  offerSecondsLeft?: number | null;
};

type TripLike = OfferTimes & { status: string };

/**
 * The longest the app is taken to need to first see an offer after the
 * server made it (one 3 s poll plus the trip read). The phone's clock may
 * be wrong, so it can only move an offer's start back by this much.
 */
export const OFFER_SEEN_DELAY_MAX_MS = 5_000;

/**
 * For a server that does not send the seconds left (OfferClock uses those).
 *
 * Seconds left on an offer, measured on the device rather than read off the
 * phone's date (review 2026-12-23: a phone clock running fast ended every
 * offer at once). The offer's length comes from the server's own two times
 * (offerExpiresAt minus matchedAt, so any clock error cancels out); the
 * time it has run comes from the device's elapsed time since the app first
 * saw it, plus how old it already was then. That age is read off the
 * phone's clock but limited to 0..OFFER_SEEN_DELAY_MAX_MS, so a clock that
 * is minutes fast or slow moves the countdown by at most that. The server
 * still decides: a late Accept or Decline is answered "not available" and
 * the screen closes (isOfferGoneError).
 */
export function offerSecondsLeftSince(
  trip: { offerExpiresAt?: string | null; matchedAt?: string | null },
  now: number,
  firstSeenAt: number,
): number {
  const matched = trip.matchedAt ? Date.parse(trip.matchedAt) : NaN;
  const expires = trip.offerExpiresAt ? Date.parse(trip.offerExpiresAt) : NaN;
  if (!Number.isFinite(matched)) return offerSecondsLeft(trip, now);
  const length = Number.isFinite(expires) ? expires - matched : LEGACY_OFFER_TTL_MS;
  if (!(length > 0)) return 0;
  const ageWhenSeen = Math.min(Math.max(firstSeenAt - matched, 0), OFFER_SEEN_DELAY_MAX_MS);
  const elapsed = Math.max(now - firstSeenAt, 0);
  const left = Math.min(length - ageWhenSeen - elapsed, length);
  return Math.max(0, Math.ceil(left / 1000));
}

/**
 * When this app session first saw each offer and when it ends (device time),
 * shared by the watcher, the Home card and the offer screen so they count down
 * together. Keyed by trip id and matchedAt: a trip offered again is a new offer.
 */
export class OfferClock {
  private readonly offers = new Map<string, { seenAt: number; endsAt: number }>();

  private offer(trip: { id: number; matchedAt?: string | null }, now: number) {
    const key = `${trip.id}:${trip.matchedAt ?? ""}`;
    const known = this.offers.get(key);
    if (known) return known;
    // Old entries are dropped; an offer lasts well under a minute.
    for (const [k, { seenAt }] of this.offers) if (now - seenAt > 10 * 60_000) this.offers.delete(k);
    const added = { seenAt: now, endsAt: Infinity };
    this.offers.set(key, added);
    return added;
  }

  firstSeen(trip: { id: number; matchedAt?: string | null }, now: number): number {
    return this.offer(trip, now).seenAt;
  }

  /**
   * `answeredAt`: when the answer with this trip reached the phone (the query's
   * dataUpdatedAt). The server's seconds left count from then, so an app opened
   * late from the ringing push shows what is really left. An answer is late by
   * its way to the phone, so the earliest end wins.
   */
  secondsLeft(trip: OfferTimes, now: number, answeredAt: number = now): number {
    const offer = this.offer(trip, now);
    const left = serverOfferSeconds(trip);
    if (left === null) return offerSecondsLeftSince(trip, now, offer.seenAt);
    offer.endsAt = Math.min(offer.endsAt, answeredAt + left * 1000);
    return Math.max(0, Math.ceil((offer.endsAt - now) / 1000));
  }
}

/** One per app session. */
export const offerClock = new OfferClock();

/**
 * The offer to open: the first "matched" trip whose countdown has not run
 * out. A list read before an offer ended (kept in the cache) does not open
 * a screen that would close again at once.
 */
export function liveOffer<T extends TripLike>(
  trips: readonly T[] | undefined,
  now: number,
  clock: OfferClock = offerClock,
  /** When this list reached the phone. */
  answeredAt: number = now,
): T | undefined {
  return trips?.find((trip) => trip.status === "matched" && clock.secondsLeft(trip, now, answeredAt) > 0);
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

  /** Opened another way (a tapped "New ride request" notification): never opened again by itself. */
  markOpened(offerId: number): void {
    this.opened.add(offerId);
  }
}

// The trip screen in front right now (focused), so a tapped notification
// does not stack a second copy of the screen the watcher already opened.
let tripScreen: { tripId: number; claim: number } | null = null;
let tripScreenClaims = 0;

/**
 * Marks trip `tripId`'s screen as the one in front; the returned release
 * clears it only if no other screen claimed since.
 */
export function claimTripScreen(tripId: number): () => void {
  const claim = ++tripScreenClaims;
  tripScreen = { tripId, claim };
  return () => {
    if (tripScreen?.claim === claim) tripScreen = null;
  };
}

/** Trip `tripId`'s screen is the one in front. */
export function tripScreenShowing(tripId: number): boolean {
  return tripScreen?.tripId === tripId;
}

/** Tests. */
export function resetTripScreen(): void {
  tripScreen = null;
  tripScreenClaims = 0;
}

/** The app's own ringing notification (lib/offer-ring-core.ts). */
export const OFFER_RING_TYPE = "trip_offer_ring";
export function isRing(data: unknown): boolean {
  return (data as { type?: unknown } | null | undefined)?.type === OFFER_RING_TYPE;
}

/** A "New ride request" push (the server's `{type:"trip_offer", tripId}`). */
export function isOfferPush(data: unknown): boolean {
  return (data as { type?: unknown } | null | undefined)?.type === "trip_offer";
}

/**
 * A ride-offer push in the foreground of the C-trike app shows no banner
 * and plays no sound: the watcher opens the offer screen by itself, which
 * rings and buzzes. It stays in the notification list.
 */
export function offerPushSilentInForeground(variant: "ejeep" | "trike", data: unknown): boolean {
  return receivesRideOffers(variant) && isOfferPush(data);
}

/**
 * What a tapped trip notification does. A ride-offer push (or the app's own
 * ring) in the C-trike app counts as the offer being opened, so the watcher does not open it
 * again; and when that trip's screen is already in front (the watcher
 * opened it), nothing new is pushed.
 */
export function tripPushTap(input: {
  variant: "ejeep" | "trike";
  data: unknown;
  tripId: number;
  showing: boolean;
  autoOpen?: OfferAutoOpen;
}): "push" | "none" {
  const { variant, data, tripId, showing, autoOpen = offerAutoOpen } = input;
  if (receivesRideOffers(variant) && (isOfferPush(data) || isRing(data))) autoOpen.markOpened(tripId);
  return showing ? "none" : "push";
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
 * Why a trip could not be read. Refused or not found: it is not this driver's
 * (any more), so a request tapped late in the notification list has ended.
 */
export function tripReadFailure(status: number | null): "ended" | "signal" {
  return status === 403 || status === 404 ? "ended" : "signal";
}

/** A refusal is final; anything else is tried 3 times more, as the query library does by itself. */
export function retryTripRead(failures: number, error: unknown): boolean {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return failures < 3 && tripReadFailure(typeof status === "number" ? status : null) === "signal";
}

/**
 * How soon the page of a ride that is over reads it again. Only while the last
 * read failed for lack of signal: the page may show a saved copy, and the
 * rating needs the server's answer.
 */
export function overTripPollMs(read: { data: unknown; status: string; error: unknown }): number | false {
  return read.data !== undefined && read.status === "error" && retryTripRead(0, read.error) ? 5_000 : false;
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
  if (tripReadFailure(input.readErrorStatus) === "ended") return true;
  if (input.status === undefined) return false;
  if (input.status === "matched") return input.secondsLeft <= 0;
  // Accepted (or further on) is the driver's own trip: not an ended offer.
  return !["accepted", "arrived", "in_progress", "completed"].includes(input.status ?? "");
}
