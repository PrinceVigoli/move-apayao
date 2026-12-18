import { getGetMyShiftCheckQueryKey, useGetMyShiftCheck, type ShiftCheckStatusResponse } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useSessionData } from "@/hooks/useSessionData";

/** Re-read now and then so a check done on another phone, or midnight, shows. */
const SHIFT_CHECK_POLL_MS = 5 * 60_000;

/**
 * The driver's pre-shift check status, fetched this app session (rule 16;
 * the path is never persisted, see lib/query-persist-rules.ts). Undefined
 * until then. For display and the E-Jeep Runs prompt only: going online
 * re-reads it fresh, and the server's 409 decides in the end.
 */
export function useShiftCheckStatus(enabled = true): ShiftCheckStatusResponse | undefined {
  const { isAuthenticated, user } = useAuth();
  const on = enabled && isAuthenticated && user?.role === "driver";
  const query = useGetMyShiftCheck({
    query: {
      queryKey: getGetMyShiftCheckQueryKey(),
      enabled: on,
      refetchInterval: SHIFT_CHECK_POLL_MS,
    },
  });
  return useSessionData(query, on);
}
