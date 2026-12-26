/**
 * The C-trike driver's rides that are not over, in one list: a new ride request
 * comes in it, and it says whether a ride is open. RideOfferWatcher asks for it,
 * Home and the driver gate read the same one.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { ListTripsQueryResult, Trip } from "@workspace/api-client-react";
import { ACTIVE_TRIP_STATUSES } from "./driver-gates";
import { OFFER_POLL_MS, liveOffer, offerClock, offerPath } from "./ride-offer";

/** An older server does not know `open` and sends the last ten rides, over or not: always look at the status. */
export const OFFER_TRIPS_PARAMS = { open: true, limit: 10 } as const;

/** While the open ride's own page asks for the ride itself, every few seconds. No new request comes then. */
export const OPEN_RIDE_POLL_MS = 15_000;

/** The ride the driver has accepted and not finished. */
export function openRide<T extends { status: string }>(trips: readonly T[] | undefined): T | undefined {
  return trips?.find((trip) => ACTIVE_TRIP_STATUSES.includes(trip.status));
}

/** How soon an online driver's list is asked for again. `pathname`: the page in front. */
export function offerPollMs(trips: readonly { id: number; status: string }[] | undefined, pathname: string): number {
  const ride = openRide(trips);
  const page = ride && offerPath(ride.id);
  return page && (pathname === page || pathname.startsWith(`${page}/`)) ? OPEN_RIDE_POLL_MS : OFFER_POLL_MS;
}

/**
 * The open ride's own page knows first that it is over: then the list must not
 * keep it open until the next answer. When the list was read stays as it was:
 * the seconds of a ride request count from then.
 */
export function closeInList(client: QueryClient, key: QueryKey, ride: Pick<Trip, "id" | "status">): void {
  if (ride.status !== "completed" && ride.status !== "cancelled") return;
  client.setQueryData<ListTripsQueryResult>(
    key,
    (list) => {
      if (!list || openRide(list.trips)?.id !== ride.id) return undefined;
      return { ...list, trips: list.trips.map((t) => (t.id === ride.id ? { ...t, status: ride.status } : t)) };
    },
    { updatedAt: client.getQueryState(key)?.dataUpdatedAt },
  );
}

/**
 * The same for a ride request that the driver declined or that ended: it goes.
 * `accepted`: it is the open ride now. One whose time is over stays: nobody
 * shows it, and a new list would end "No signal" on a dead line.
 */
export function answerInList(client: QueryClient, key: QueryKey, tripId: number, accepted = false): void {
  const updatedAt = client.getQueryState(key)?.dataUpdatedAt;
  client.setQueryData<ListTripsQueryResult>(
    key,
    (list) => {
      const request = list?.trips.find((t) => t.id === tripId && t.status === "matched");
      if (!list || !request) return undefined;
      if (accepted) return { ...list, trips: list.trips.map((t) => (t === request ? { ...t, status: "accepted" } : t)) };
      if (!liveOffer([request], Date.now(), offerClock, updatedAt)) return undefined;
      return { ...list, trips: list.trips.filter((t) => t !== request) };
    },
    { updatedAt },
  );
}
