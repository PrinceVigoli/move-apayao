import { useEffect } from "react";
import { usePathname, useRouter } from "expo-router";
import { getListTripsQueryKey, useListTrips } from "@workspace/api-client-react";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { LIVE_QUERY_TAG } from "@/lib/query-persist-rules";
import { OFFER_POLL_MS, liveOffer, offerAutoOpen, offerClock, offerPath, tripScreenShowing } from "@/lib/ride-offer";

/** The trips list query the Home screen reads too (same key: one poll, one cache). */
export const OFFER_TRIPS_PARAMS = { limit: 10 } as const;
export const offerTripsQueryKey = () => [...getListTripsQueryKey(OFFER_TRIPS_PARAMS), LIVE_QUERY_TAG];

/**
 * C-trike only (mounted by the tabs layout, so it runs whichever tab is
 * open, and under the trip screens too). While the driver is online it reads
 * their trips every 3 s; a new offer ("matched" trip) opens the full-screen
 * offer by itself, once per trip. The offer screen vibrates and counts down.
 */
export function RideOfferWatcher() {
  const { isOnline } = useDriverStatus();
  const router = useRouter();
  const pathname = usePathname();
  const { data, dataUpdatedAt } = useListTrips(OFFER_TRIPS_PARAMS, {
    query: {
      // How offers reach the driver: tagged live, never saved to the device.
      queryKey: offerTripsQueryKey(),
      refetchInterval: isOnline ? OFFER_POLL_MS : false,
      enabled: isOnline,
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

  return null;
}
