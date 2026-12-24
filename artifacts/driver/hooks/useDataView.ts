import { useRef } from "react";
import { dataView, heldView, type DataQuery, type DataView } from "@/lib/lgu-signal";
import { useIsOffline } from "@/lib/network";

/** `dataView` for a request that repeats by itself: each new try does not flash "loading". */
export function useDataView(query: DataQuery): DataView {
  const offline = useIsOffline();
  const last = useRef<DataView | null>(null);
  // Same answer for the same inputs, so updating the ref in render is safe.
  const view = heldView(last.current, dataView(query, offline));
  last.current = view;
  return view;
}
