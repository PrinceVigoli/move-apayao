import { getGetProfileQueryKey, useGetProfile } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { needsAgeConfirmation, needsReconsent } from "@/lib/legal";

/**
 * Whether the signed-in passenger must agree to the current Terms and Privacy
 * Notice. Decided only from a profile fetched this app session (rule 16): the
 * profile is persisted for display, and a stale saved copy must never put an
 * offline passenger on a consent screen they cannot submit.
 */
export function useReconsent(): { needed: boolean; showAge: boolean } {
  const { isAuthenticated } = useAuth();
  const profile = useGetProfile({
    query: { queryKey: getGetProfileQueryKey(), enabled: isAuthenticated },
  });
  const user = profile.data?.user;
  const fresh = isAuthenticated && profile.isFetchedAfterMount && profile.isSuccess && !!user;
  return {
    needed: fresh && needsReconsent(user!),
    showAge: !!user && needsAgeConfirmation(user),
  };
}
