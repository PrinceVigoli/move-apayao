/**
 * A ride request on the ride page (C-trike). Two answers have it: the list
 * that RideOfferWatcher reads every 3 s, which is there before the page opens,
 * and the page's own GET /trips/:id. The newer one counts. For a ride that is
 * not a request the page's own answer is the only truth.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import type { Trip } from "@workspace/api-client-react";
import { liveOffer, offerClock, type OfferClock } from "./ride-offer";
import { LEGACY_OFFER_TTL_MS } from "./trike-home";

type OfferTimes = Pick<Trip, "matchedAt" | "offerExpiresAt" | "offerSecondsLeft">;
type RequestTrip = OfferTimes & { id: number; status: string };

/** `answeredAt`: when it reached the phone (the query's dataUpdatedAt). */
interface Answer<T> {
  trip: T;
  answeredAt: number;
}

export interface RideRequest<T> {
  tripId: number;
  /** The ride as the page shows it, and when that answer came. */
  trip: T | undefined;
  answeredAt: number;
  /** The newest list has it as a request. */
  listed: boolean;
  /** A newer list shows that it is no longer offered to this driver. */
  gone: boolean;
  /** The list has another request for this driver: RideOfferWatcher opens it over this page. */
  next: boolean;
  /** The newest answer that had it as a request. Kept, so the page does not go blank while it closes. */
  request: Answer<T> | null;
  /** When the first such answer came. */
  since: number;
  /** When the newest list came. */
  listAt: number;
}

/** Offered to this driver, or taken by them. */
const THEIRS = ["matched", "accepted", "arrived", "in_progress", "completed"];

/** `before`: what this gave last time. The same answers again change nothing. */
export function nextRideRequest<T extends RequestTrip>(
  before: RideRequest<T> | null,
  input: {
    tripId: number;
    /** The page's own answer. */
    own: { trip: T | undefined; answeredAt: number };
    list: { trips: readonly T[] | undefined; answeredAt: number };
    now: number;
    clock?: OfferClock;
  },
): RideRequest<T> {
  const { tripId, own, list, now, clock = offerClock } = input;
  const last = before?.tripId === tripId ? before : null;
  const inList = list.trips?.find((trip) => trip.id === tripId);
  const listed =
    inList?.status === "matched" &&
    // A list from before the phone slept can still have a request that is over.
    (!!last?.request || clock.secondsLeft(inList, now, list.answeredAt) > 0);

  const answers: Answer<T>[] = last?.request ? [last.request] : [];
  if (own.trip?.status === "matched") answers.push({ trip: own.trip, answeredAt: own.answeredAt });
  if (inList && listed) answers.push({ trip: inList, answeredAt: list.answeredAt });
  const request = answers.length ? answers.reduce((a, b) => (b.answeredAt >= a.answeredAt ? b : a)) : null;
  const since = last?.request ? last.since : (request?.answeredAt ?? 0);
  const settled = own.trip && own.trip.status !== "matched" ? { trip: own.trip, answeredAt: own.answeredAt } : null;

  // A list on its way since before the request says nothing about it. The next
  // one is asked for only when the last one is there, so it is newer for sure.
  const askedSince = !!last?.request && last.listAt >= last.since && list.answeredAt > last.listAt;
  const missing = askedSince && list.answeredAt > (request?.answeredAt ?? 0) && !THEIRS.includes(inList?.status ?? "");
  const gone = !settled && (!!last?.gone || missing);

  const shown = settled ?? request;
  return {
    tripId,
    trip: shown?.trip,
    answeredAt: shown?.answeredAt ?? 0,
    listed,
    gone,
    next: !!liveOffer(list.trips?.filter((trip) => trip.id !== tripId), now, clock, list.answeredAt),
    request,
    since,
    listAt: list.answeredAt,
  };
}

/**
 * The HTTP status of the page's last failed read, unless an answer came after
 * it: the list may have shown the request since. Null without one (no signal).
 */
export function newerReadError(
  read: { isError: boolean; error: unknown; errorUpdatedAt: number },
  answeredAt: number,
): number | null {
  const status = (read.error as { status?: unknown } | null | undefined)?.status;
  return read.isError && read.errorUpdatedAt >= answeredAt && typeof status === "number" ? status : null;
}

/** How much of the time to answer is left, from 1 to 0. How long that is comes from the server. */
export function offerShare(trip: Pick<Trip, "matchedAt" | "offerExpiresAt">, secondsLeft: number): number {
  const length = Date.parse(trip.offerExpiresAt ?? "") - Date.parse(trip.matchedAt ?? "");
  const share = (secondsLeft * 1000) / (length > 0 ? length : LEGACY_OFFER_TTL_MS);
  return Math.min(1, Math.max(0, share));
}
