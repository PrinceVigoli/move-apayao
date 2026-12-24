import { useEffect } from "react";
import { AppState } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetPendingRating,
  getGetPendingRatingQueryKey,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";

/**
 * The oldest completed trip or e-jeep reservation the passenger has not rated
 * yet (null when none). This app only ever signs in passengers, so being
 * authenticated is the passenger check. Refetches whenever the app returns to
 * the foreground so the prompt comes back after the app was closed or hidden.
 */
export function usePendingRating() {
  const { isAuthenticated } = useAuth();
  const query = useGetPendingRating({
    query: {
      queryKey: getGetPendingRatingQueryKey(),
      enabled: isAuthenticated,
    },
  });
  const { refetch } = query;

  useEffect(() => {
    if (!isAuthenticated) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void refetch();
    });
    return () => sub.remove();
  }, [isAuthenticated, refetch]);

  return {
    item: isAuthenticated ? (query.data?.item ?? null) : null,
  };
}

/** The ride on this screen ended: its rating is asked for now, also when no push says so. */
export function useRatingOnceOver(completed: boolean): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (completed) void queryClient.invalidateQueries({ queryKey: getGetPendingRatingQueryKey() });
  }, [completed, queryClient]);
}
