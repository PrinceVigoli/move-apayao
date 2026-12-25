import { useEffect, useRef } from "react";
import { useScreenVisible } from "@/hooks/useTripChat";

/**
 * Fetches a list again every time its page comes back into view: another page
 * closed, another tab, or the app from the background. React Native tells
 * react-query nothing of this, so a page that stayed open would keep its old
 * list. Pass `cancelRefetch: false`: the first time the page is already
 * fetching.
 */
export function useRefetchOnReturn(refetch: () => unknown, enabled = true) {
  const visible = useScreenVisible();
  const latest = useRef(refetch);
  latest.current = refetch;
  useEffect(() => {
    if (visible && enabled) void latest.current();
  }, [visible, enabled]);
}
