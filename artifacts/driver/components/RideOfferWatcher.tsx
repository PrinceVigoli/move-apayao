import { useEffect } from "react";
import { usePathname, useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { getGetTripQueryKey, getListTripsQueryKey, useGetTrip, useListTrips } from "@workspace/api-client-react";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { OFFER_TRIPS_PARAMS, closeInList, offerPollMs, openRide } from "@/lib/open-rides";
import { LIVE_QUERY_TAG } from "@/lib/query-persist-rules";
import { liveOffer, offerAutoOpen, offerClock, offerPath, retryTripRead, tripScreenShowing } from "@/lib/ride-offer";

/** The list that Home, the ride page and the driver gate read too (one key: one question, one answer). */
export { OFFER_TRIPS_PARAMS };
export const offerTripsQueryKey = () => [...getListTripsQueryKey(OFFER_TRIPS_PARAMS), LIVE_QUERY_TAG];

/**
 * C-trike only (mounted by the tabs layout, so it runs whichever tab is
 * open, and under the trip screens too). While the driver is online it asks
 * for their open rides every 3 s, and more seldom while the page of an open
 * ride is in front (lib/open-rides.ts); a new offer ("matched" trip) opens the
 * full-screen offer by itself, once per trip. The offer screen vibrates and
 * counts down.
 */
export function RideOfferWatcher() {
  const { isOnline } = useDriverStatus();
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data, dataUpdatedAt } = useListTrips(OFFER_TRIPS_PARAMS, {
    query: {
      // How offers reach the driver: tagged live, never saved to the device.
      queryKey: offerTripsQueryKey(),
      enabled: isOnline,
      refetchInterval: (query) => offerPollMs(query.state.data?.trips, pathname),
    },
  });
  const offerId = liveOffer(data?.trips, Date.now(), offerClock, dataUpdatedAt)?.id;

  useEffect(() => {
    const open = offerAutoOpen.take({
      online: isOnline,
      offerId,
      // On screen already: opened from the Home card or a tapped notification.
      showing: offerId !== undefined && (pathname === offerPath(offerId) || tripScreenShowing(offerId)),
    });
    if (open && offerId !== undefined) router.push(offerPath(offerId) as never);
    // The router object is stable; the offer, the shift and the screen decide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline, offerId, pathname]);

  // The page of the open ride is the first to know that it is over. Only read
  // here; `retry` is that page's, as a query keeps the options of its last reader.
  const openId = openRide(data?.trips)?.id ?? 0;
  const { data: page } = useGetTrip(openId, {
    query: { queryKey: getGetTripQueryKey(openId), enabled: false, retry: retryTripRead },
  });
  const ride = page?.trip;
  useEffect(() => {
    if (ride) closeInList(queryClient, offerTripsQueryKey(), ride);
    // `data`: an answer that was on its way has the ride open again.
  }, [ride, data, queryClient]);

  return null;
}
