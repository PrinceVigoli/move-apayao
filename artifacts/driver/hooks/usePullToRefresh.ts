import { useCallback, useEffect, useRef, useState } from "react";
import { doneOrOffline } from "@/lib/pull-refresh";

/**
 * Pull-to-refresh state that only reflects a pull the user started.
 *
 * Do not bind a RefreshControl's `refreshing` to `query.isRefetching` on a
 * query with a `refetchInterval`: isRefetching is also true during each
 * background poll, and Android then shows the swipe spinner every few seconds
 * although nobody pulled. This hook keeps its own flag, set on pull and
 * cleared when the given refetch settles, or at once without signal.
 *
 * `refetch` should call the screen's existing refetch()es (it may return a
 * promise or several via Promise.all). It is not otherwise changed.
 */
export function usePullToRefresh(refetch: () => unknown) {
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void doneOrOffline(Promise.resolve().then(refetch)).then(() => {
      if (mounted.current) setRefreshing(false);
    });
  }, [refetch]);
  return { refreshing, onRefresh };
}
