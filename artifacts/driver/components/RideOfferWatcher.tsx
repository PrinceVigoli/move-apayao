import { useEffect, useRef, type RefObject } from "react";
import { AppState } from "react-native";
import { usePathname, useRouter } from "expo-router";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  getGetEarningsQueryKey,
  getGetMyEarningsQueryKey,
  getGetTripQueryKey,
  getListTripsQueryKey,
  getTrip,
  useGetTrip,
  useListTrips,
  type ListTripsQueryResult,
} from "@workspace/api-client-react";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { forgetFinishPress, pressEnd, pressToRead, takeFinishPress, unansweredPresses } from "@/lib/finish-press";
import { getFinishedRide, showFinishedRide } from "@/lib/finished-ride";
import { OFFER_TRIPS_PARAMS, closeInList, offerPollMs, openRide } from "@/lib/open-rides";
import { LIVE_QUERY_TAG } from "@/lib/query-persist-rules";
import { liveOffer, offerAutoOpen, offerClock, offerPath, retryTripRead, tripScreenShowing } from "@/lib/ride-offer";

/** The list that Home, the ride page and the driver gate read too (one key: one question, one answer). */
export { OFFER_TRIPS_PARAMS };
export const offerTripsQueryKey = () => [...getListTripsQueryKey(OFFER_TRIPS_PARAMS), LIVE_QUERY_TAG];

const appInFront = () => AppState.currentState === "active";

/** The rides that readFinish is reading. */
const asking = new Set<number>();

/**
 * "Cash received" got no answer and the driver went Home himself: reads the
 * ride once and says there what its page would have said (lib/finish-press.ts).
 */
async function readFinish(client: QueryClient, tripId: number, front: RefObject<string>): Promise<void> {
  if (asking.has(tripId)) return;
  asking.add(tripId);
  try {
    const { trip } = await client.fetchQuery({
      queryKey: getGetTripQueryKey(tripId),
      queryFn: ({ signal }) => getTrip(tripId, { signal }),
    });
    const end = pressEnd({
      tripId,
      status: trip.status,
      trips: client.getQueryData<ListTripsQueryResult>(offerTripsQueryKey())?.trips,
      pathname: front.current,
      active: appInFront(),
      onHome: getFinishedRide()?.tripId ?? null,
    });
    if (end === "forget") forgetFinishPress(tripId);
    if (end !== "tell" && end !== "count") return;
    const press = takeFinishPress(tripId);
    if (!press) return;
    closeInList(client, offerTripsQueryKey(), trip);
    void client.invalidateQueries({ queryKey: getGetEarningsQueryKey() });
    void client.invalidateQueries({ queryKey: getGetMyEarningsQueryKey() });
    if (end === "tell") showFinishedRide({ tripId, fareAmount: press.cash, finishedAt: Date.now() });
  } catch (error) {
    // Without signal the next answer of the list asks again. Refused, it is not this driver's ride.
    if (!retryTripRead(0, error)) forgetFinishPress(tripId);
  } finally {
    asking.delete(tripId);
  }
}

/**
 * C-trike only (mounted by the tabs layout, so it runs whichever tab is
 * open, and under the trip screens too). While the driver is online it asks
 * for their open rides every 3 s, and less often while the page of an open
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

  const front = useRef(pathname);
  useEffect(() => {
    front.current = pathname;
    const tripId = pressToRead({ presses: unansweredPresses(), trips: data?.trips, pathname, active: appInFront() });
    if (tripId !== undefined) void readFinish(queryClient, tripId, front);
    // `dataUpdatedAt`: an answer that says the same as the last one asks again too.
  }, [data, dataUpdatedAt, pathname, queryClient]);

  return null;
}
