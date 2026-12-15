import { getGetProfileQueryKey, useGetProfile } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { isServiceClassForOtherApp, isWrongAppError } from "@/lib/wrong-app";

/**
 * True when the signed-in account belongs to the other driver app: the server
 * answered 403 WRONG_SERVICE_APP, or the loaded profile's service class maps
 * to the other app. Shares the profile query with the rest of the app.
 */
export function useWrongApp(): boolean {
  const { isAuthenticated } = useAuth();
  const profile = useGetProfile({
    query: {
      queryKey: getGetProfileQueryKey(),
      enabled: isAuthenticated,
      retry: (count, err) => !isWrongAppError(err) && count < 3,
    },
  });
  return (
    isAuthenticated &&
    (isWrongAppError(profile.error) ||
      isServiceClassForOtherApp(profile.data?.driverProfile?.serviceClass))
  );
}
