import { useEffect, useRef } from "react";
import { useRouter } from "expo-router";
import { APP_VARIANT } from "@/lib/app-variant";
import { forgetActiveNavigation, readActiveNavigation } from "@/lib/navigation-resume";

/**
 * Trike app, once per launch: if the navigation screen was open when
 * Android killed the app, tapping the "Navigating to … — tap to return"
 * notification starts the app here, so reopen the trip and its navigation
 * screen on top. The screen re-fetches the trip and closes itself unless it
 * is still navigable (rule 16). Another account's marker is dropped.
 */
export function useResumeNavigation(ready: boolean, userId: string | null | undefined): void {
  const router = useRouter();
  const done = useRef(false);
  useEffect(() => {
    if (APP_VARIANT !== "trike" || !ready || !userId || done.current) return;
    done.current = true;
    void readActiveNavigation().then((nav) => {
      if (!nav) return;
      if (nav.ownerId !== userId) {
        void forgetActiveNavigation();
        return;
      }
      router.push(`/trip/${nav.tripId}` as never);
      router.push(`/trip/${nav.tripId}/navigate` as never);
    });
  }, [ready, userId, router]);
}
