import { getGetProfileQueryKey, useGetProfile } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { isServiceClassForOtherApp, isWrongAppError } from "@/lib/wrong-app";

/**
 * `wrongApp` is true when the signed-in account belongs to the other driver
 * app: the server answered 403 WRONG_SERVICE_APP, or the loaded profile's
 * service class maps to the other app. `decided` is true once the profile
 * query has resolved (success or error), so callers can wait for the answer
 * before starting work that must not run for a wrong-app account.
 * Shares the profile query with the rest of the app.
 */
export function useWrongApp(): { wrongApp: boolean; decided: boolean } {
  const { isAuthenticated } = useAuth();
  const profile = useGetProfile({
    query: {
      queryKey: getGetProfileQueryKey(),
      enabled: isAuthenticated,
      retry: (count, err) => !isWrongAppError(err) && count < 3,
    },
  });
  const wrongApp =
    isAuthenticated &&
    (isWrongAppError(profile.error) ||
      isServiceClassForOtherApp(profile.data?.driverProfile?.serviceClass));
  // Fetched in this app session: never decide from cached data alone, so a
  // wrong-class driver can't start broadcasting before the server answers.
  const decided =
    isAuthenticated &&
    profile.isFetchedAfterMount &&
    (profile.isSuccess || profile.isError);
  return { wrongApp, decided };
}
