import {
  getGetProfileQueryKey,
  getListMyFixedLoopReservationsQueryKey,
  getListTripsQueryKey,
  useGetProfile,
  useListMyFixedLoopReservations,
  useListTrips,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useSessionData } from "@/hooks/useSessionData";
import { needsAgeConfirmation, needsReconsent } from "@/lib/legal";
import { deriveActiveRide } from "@/lib/passenger-gates";

const ACTIVE_RIDE_POLL_MS = 30_000;

/**
 * Whether the signed-in passenger must agree to the current Terms and Privacy
 * Notice, and whether they are mid-ride (re-consent then waits as a banner).
 *
 * Every input is latched on "fetched successfully this app session"
 * (lib/session-latch.ts, rule 16): a profile restored from disk never puts an
 * offline passenger on a consent screen, and one failed refetch on weak
 * signal never hides a gate that is already showing. The ride queries run
 * only while re-consent is needed.
 */
export function useReconsent(): { needed: boolean; showAge: boolean; activeRide: boolean | "unknown" } {
  const { isAuthenticated } = useAuth();
  const profile = useGetProfile({
    query: { queryKey: getGetProfileQueryKey(), enabled: isAuthenticated },
  });
  const user = useSessionData(profile, isAuthenticated)?.user;
  const needed = isAuthenticated && !!user && needsReconsent(user);

  const trips = useListTrips(
    { limit: 5 },
    { query: { queryKey: getListTripsQueryKey({ limit: 5 }), enabled: needed, refetchInterval: ACTIVE_RIDE_POLL_MS } },
  );
  const reservations = useListMyFixedLoopReservations(
    { limit: 20, offset: 0 },
    {
      query: {
        queryKey: getListMyFixedLoopReservationsQueryKey({ limit: 20, offset: 0 }),
        enabled: needed,
        refetchInterval: ACTIVE_RIDE_POLL_MS,
      },
    },
  );
  const tripData = useSessionData(trips, needed);
  const reservationData = useSessionData(reservations, needed);

  return {
    needed,
    showAge: !!user && needsAgeConfirmation(user),
    activeRide: deriveActiveRide({ trips: tripData?.trips, reservations: reservationData?.reservations }),
  };
}
