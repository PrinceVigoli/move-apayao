import { useEffect, useRef } from "react";
import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { getGetTripQueryKey, getTrip } from "@workspace/api-client-react";
import { APP_VARIANT } from "@/lib/app-variant";
import { forgetActiveNavigation, readActiveNavigation } from "@/lib/navigation-resume";

/** Statuses a resumed navigation may reopen (the screen handles each). */
const RESUMABLE = ["accepted", "arrived", "in_progress"];

/**
 * Trike app, once per launch: if the navigation screen was open when
 * Android killed the app, tapping the "Navigating to … — tap to return"
 * notification starts the app here, so reopen the trip and its navigation
 * screen on top.
 *
 * Review I5: the trip is fetched first (rule 16). Navigation reopens only if
 * the trip is still accepted, arrived or in progress and assigned to this
 * driver. Otherwise, or if the fetch fails, the marker is cleared and
 * nothing opens. Another account's marker, or an expired one, is dropped.
 */
export function useResumeNavigation(ready: boolean, userId: string | null | undefined): void {
  const router = useRouter();
  const queryClient = useQueryClient();
  const done = useRef(false);
  useEffect(() => {
    if (APP_VARIANT !== "trike" || !ready || !userId || done.current) return;
    done.current = true;
    void (async () => {
      const nav = await readActiveNavigation();
      if (!nav) return;
      if (nav.ownerId !== userId) {
        await forgetActiveNavigation();
        return;
      }
      try {
        const data = await queryClient.fetchQuery({
          queryKey: getGetTripQueryKey(nav.tripId),
          queryFn: ({ signal }) => getTrip(nav.tripId, { signal }),
          staleTime: 0,
        });
        const trip = data?.trip;
        if (!trip || trip.driverId !== userId || !RESUMABLE.includes(trip.status)) {
          await forgetActiveNavigation(nav.tripId);
          return;
        }
      } catch {
        await forgetActiveNavigation(nav.tripId);
        return;
      }
      router.push(`/trip/${nav.tripId}` as never);
      router.push(`/trip/${nav.tripId}/navigate` as never);
    })();
  }, [ready, userId, router, queryClient]);
}
