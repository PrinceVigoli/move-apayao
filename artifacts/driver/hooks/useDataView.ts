import { useEffect, useRef, useState } from "react";
import { dataView, heldView, noAnswerYet, NO_ANSWER_MS, type DataQuery, type DataView } from "@/lib/lgu-signal";
import { useIsOffline } from "@/lib/network";

/** The phone says it is connected, but this request has waited too long for an answer. */
export function useNoAnswer(query: DataQuery): boolean {
  const asking = query.fetchStatus === "fetching";
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setLate(true), NO_ANSWER_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [asking]);
  return noAnswerYet(query, late);
}

/** `dataView` for a request that repeats by itself: each new try does not flash "loading". */
export function useDataView(query: DataQuery): DataView {
  const deviceOffline = useIsOffline();
  const noAnswer = useNoAnswer(query);
  const last = useRef<DataView | null>(null);
  // Same answer for the same inputs, so updating the ref in render is safe.
  const view = heldView(last.current, dataView(query, deviceOffline || noAnswer));
  last.current = view;
  return view;
}
