import { useRef } from "react";
import { useListTrips, type Trip } from "@workspace/api-client-react";
import { OFFER_TRIPS_PARAMS, offerTripsQueryKey } from "@/components/RideOfferWatcher";
import { nextRideRequest, type RideRequest } from "@/lib/ride-request";

/**
 * The ride page's ride, from its own answer or from the list that
 * RideOfferWatcher keeps reading (lib/ride-request.ts). This page never asks
 * for the list.
 */
export function useRideRequest(
  tripId: number,
  own: { trip: Trip | undefined; answeredAt: number },
): RideRequest<Trip> {
  const list = useListTrips(OFFER_TRIPS_PARAMS, {
    query: { queryKey: offerTripsQueryKey(), enabled: false },
  });
  const last = useRef<RideRequest<Trip> | null>(null);
  // Idempotent for the same answers, so updating the ref in render is safe.
  last.current = nextRideRequest(last.current, {
    tripId,
    own,
    list: { trips: list.data?.trips, answeredAt: list.dataUpdatedAt },
    now: Date.now(),
  });
  return last.current;
}
