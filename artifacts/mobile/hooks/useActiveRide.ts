import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCurrentEtrikeWaitQueryKey,
  getGetPendingRatingQueryKey,
  getGetTripQueryKey,
  getListMyFixedLoopReservationsQueryKey,
  getListTripsQueryKey,
  useGetCurrentEtrikeWait,
  useGetTrip,
  useListMyFixedLoopReservations,
  useListTrips,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useScreenVisible } from "@/hooks/useTripChat";
import {
  ACTIVE_RIDE_POLL_MS,
  activeRideCards,
  openRides,
  rideBegan,
  rideOver,
  ridesFailed,
  ridesSaved,
  type ActiveRideCard,
  type OpenRides,
} from "@/lib/active-ride";
import { positionKnown } from "@/lib/ejeep-booking";
import { useIsOffline } from "@/lib/network";

/**
 * The passenger's active rides, refreshed when the screen comes into view and
 * every 15 s while it stays there. `saved`: no signal, so the cards show what
 * the phone kept. `failed`: a list never loaded, so a ride may be missing.
 * `onBegin` is called when a new ride appears.
 */
export function useActiveRide(onBegin?: () => void): { cards: ActiveRideCard[]; saved: boolean; failed: boolean } {
  const { isAuthenticated } = useAuth();
  const visible = useScreenVisible();
  const offline = useIsOffline();
  const [nowMs, setNowMs] = useState(() => Date.now());

  const trips = useListTrips(
    { limit: 5 },
    { query: { queryKey: getListTripsQueryKey({ limit: 5 }), enabled: isAuthenticated } },
  );
  const wait = useGetCurrentEtrikeWait({
    query: { queryKey: getGetCurrentEtrikeWaitQueryKey(), enabled: isAuthenticated },
  });
  const reservations = useListMyFixedLoopReservations(
    { active: true },
    { query: { queryKey: getListMyFixedLoopReservationsQueryKey({ active: true }), enabled: isAuthenticated } },
  );

  // The driver ended the ride while this page stayed open: its rating is asked for now, also when no push says so.
  const queryClient = useQueryClient();
  const openRef = useRef<OpenRides>({});
  const beganRef = useRef(onBegin);
  beganRef.current = onBegin;
  const tripList = trips.data?.trips;
  const waiting = wait.data?.wait;
  const ticketList = reservations.data?.reservations;
  useEffect(() => {
    const now = openRides({ trips: tripList, wait: waiting, reservations: ticketList });
    if (rideOver(openRef.current, now)) {
      void queryClient.invalidateQueries({ queryKey: getGetPendingRatingQueryKey() });
    }
    if (rideBegan(openRef.current, now)) beganRef.current?.();
    openRef.current = now;
  }, [tripList, waiting, ticketList, queryClient]);

  // The trip list has no driver, so the name comes from the trip itself.
  const accepted = trips.data?.trips.find((trip) => trip.status === "accepted");
  const acceptedId = accepted?.id ?? 0;
  const detail = useGetTrip(acceptedId, {
    query: { queryKey: getGetTripQueryKey(acceptedId), enabled: isAuthenticated && accepted !== undefined },
  });
  const driver = detail.data?.driver;
  // A saved answer can still hold a driver who had this trip before.
  const driverName = accepted && driver && driver.id === accepted.driverId ? driver.fullName : null;

  const refreshRef = useRef<() => void>(() => undefined);
  refreshRef.current = () => {
    for (const query of [trips, wait, reservations]) void query.refetch({ cancelRefetch: false });
    if (accepted && !driverName) void detail.refetch({ cancelRefetch: false });
  };
  useEffect(() => {
    if (!visible || !isAuthenticated) return;
    const refresh = () => {
      setNowMs(Date.now());
      refreshRef.current();
    };
    refresh();
    const timer = setInterval(refresh, ACTIVE_RIDE_POLL_MS);
    return () => clearInterval(timer);
  }, [visible, isAuthenticated]);

  const lists = [trips, wait, reservations];
  const saved = ridesSaved(offline, lists);
  const cards = activeRideCards({
    trips: trips.data?.trips,
    driverName,
    wait: wait.data?.wait,
    reservations: reservations.data?.reservations,
    saved,
    ticketsKnown: positionKnown({ offline, isError: reservations.isError, dataUpdatedAt: reservations.dataUpdatedAt }, nowMs),
    nowMs,
  });
  return { cards, saved, failed: ridesFailed(offline, lists) };
}
