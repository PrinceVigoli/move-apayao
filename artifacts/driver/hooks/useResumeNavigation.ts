import { useEffect, useRef } from "react";
import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { getGetTripQueryKey, getTrip } from "@workspace/api-client-react";
import { APP_VARIANT } from "@/lib/app-variant";
import { forgetActiveNavigation, readActiveNavigation } from "@/lib/navigation-resume";
import { resumeDecision } from "@/lib/navigation";
import { chatPushTappedThisLaunch } from "@/lib/chat-surface";
import { noteTripLoaded } from "@/lib/trips-this-run";

/**
 * Trike app, once per launch: if the navigation screen was open when
 * Android killed the app, tapping the "Navigating to … — tap to return"
 * notification starts the app here, so reopen the trip and its navigation
 * screen on top.
 *
 * Review I5: the trip is fetched first (rule 16). Navigation reopens only if
 * the trip is still accepted, arrived or in progress and assigned to this
 * driver. The marker is cleared only when the trip is definitely gone
 * (`resumeDecision`: 404/403, another status, another driver); a network
 * error, timeout or 5xx keeps it. Another account's marker, or an expired
 * one, is dropped.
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
      let result: Parameters<typeof resumeDecision>[0];
      try {
        const data = await queryClient.fetchQuery({
          queryKey: getGetTripQueryKey(nav.tripId),
          queryFn: ({ signal }) => getTrip(nav.tripId, { signal }),
          staleTime: 0,
          retry: false,
        });
        result = { ok: true, trip: data?.trip };
      } catch (error) {
        result = { ok: false, error };
      }
      const decision = resumeDecision(result, userId);
      if (decision === "forget") await forgetActiveNavigation(nav.tripId);
      // "keep": not reachable now (offline, timeout, 5xx); the marker stays
      // for a later launch until its 12 h expiry, and nothing opens.
      if (decision !== "resume") return;
      noteTripLoaded(userId, nav.tripId);
      // A tapped chat push opened (or is opening) its chat: don't cover it.
      if (chatPushTappedThisLaunch()) return;
      router.push(`/trip/${nav.tripId}` as never);
      router.push(`/trip/${nav.tripId}/navigate` as never);
    })();
  }, [ready, userId, router, queryClient]);
}
