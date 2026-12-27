import { useEffect, useState } from "react";
import {
  getGetProfileQueryKey,
  getListMyFixedLoopReservationsQueryKey,
  getListTripsQueryKey,
  getManilaDate,
  useGetProfile,
  useListMyFixedLoopReservations,
  useListTrips,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useSessionData } from "@/hooks/useSessionData";
import { needsAgeConfirmation, needsReconsent } from "@/lib/legal";
import { OPEN_TRIP_STATUSES, deriveActiveRide } from "@/lib/passenger-gates";
import { answeredSince } from "@/lib/session-latch";

const ACTIVE_RIDE_POLL_MS = 30_000;

/**
 * Whether the signed-in passenger must agree to the current Terms and Privacy
 * Notice, and whether they are mid-ride (re-consent then waits as a banner,
 * and the required rating waits too).
 *
 * Every input is latched on "fetched successfully this app session"
 * (lib/session-latch.ts, rule 16): a profile restored from disk never puts an
 * offline passenger on a consent screen, and one failed refetch on weak
 * signal never hides a gate that is already showing. The ride queries run
 * only while re-consent is needed or a rating waits, and only an answer from
 * after that moment counts.
 */
export function useReconsent(ratingWaiting: boolean): {
  needed: boolean;
  showAge: boolean;
  activeRide: boolean | "unknown";
  openRide: boolean | "unknown";
} {
  const { isAuthenticated } = useAuth();
  const profile = useGetProfile({
    query: { queryKey: getGetProfileQueryKey(), enabled: isAuthenticated },
  });
  const user = useSessionData(profile, isAuthenticated)?.user;
  const needed = isAuthenticated && !!user && needsReconsent(user);
  const watching = needed || ratingWaiting;
  const [sinceMs, setSinceMs] = useState(Infinity);
  useEffect(() => setSinceMs(watching ? Date.now() : Infinity), [watching]);

  const trips = useListTrips(
    { limit: 5 },
    { query: { queryKey: getListTripsQueryKey({ limit: 5 }), enabled: watching, refetchInterval: ACTIVE_RIDE_POLL_MS } },
  );
  const reservations = useListMyFixedLoopReservations(
    { limit: 20, offset: 0 },
    {
      query: {
        queryKey: getListMyFixedLoopReservationsQueryKey({ limit: 20, offset: 0 }),
        enabled: watching,
        refetchInterval: ACTIVE_RIDE_POLL_MS,
      },
    },
  );
  const tripData = useSessionData(answeredSince(trips, sinceMs), watching);
  const reservationData = useSessionData(answeredSince(reservations, sinceMs), watching);
  const rides = {
    trips: tripData?.trips,
    reservations: reservationData?.reservations,
    today: getManilaDate(new Date(reservations.dataUpdatedAt)),
  };

  return {
    needed,
    showAge: !!user && needsAgeConfirmation(user),
    activeRide: deriveActiveRide(rides),
    openRide: deriveActiveRide(rides, OPEN_TRIP_STATUSES),
  };
}
