import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { usePathname } from "expo-router";
import {
  getGetTripQueryKey,
  getListTripsQueryKey,
  useGetTrip,
  useListTrips,
  type Trip,
} from "@workspace/api-client-react";
import {
  fareQuestionKey,
  fareWatchPollMs,
  fareWatchTripId,
  nextFareDeadline,
  type FareDeadline,
} from "@/lib/fare-confirm";
import { isForegroundAppState } from "@/lib/screen-visibility";
import { nextSessionLatch } from "@/lib/session-latch";

export interface FareQuestion {
  /** The new fare to answer, or null. */
  question: { key: string; trip: Trip; deadline: FareDeadline } | null;
  /** Answered, or too late: this question is not shown again. */
  close: () => void;
  refresh: () => void;
}

/**
 * Watches the passenger's ride for a new fare to answer, on whatever screen
 * they are. Used once, at the root. Only an answer fetched in this session
 * counts: a copy saved on the phone can hold a question from long ago.
 */
export function useFareQuestion(enabled: boolean): FareQuestion {
  const pathname = usePathname();
  const [active, setActive] = useState(true);
  const [closedKey, setClosedKey] = useState<string | null>(null);

  // New rides come in through the shared list: a booking, a push and the home
  // screen all refresh it.
  const trips = useListTrips({ limit: 5 }, { query: { queryKey: getListTripsQueryKey({ limit: 5 }), enabled } });
  const tripId = enabled ? fareWatchTripId(trips.data?.trips, pathname) : 0;
  // The trip screen asks for the same ride itself.
  const watch = active && pathname !== `/trip/${tripId}`;
  const detail = useGetTrip(tripId, {
    query: {
      queryKey: getGetTripQueryKey(tripId),
      enabled: tripId !== 0,
      refetchInterval: (query) => (watch ? fareWatchPollMs(query.state.data?.trip) : false),
    },
  });

  const freshId = useRef(0);
  freshId.current = nextSessionLatch(freshId.current === tripId, detail, tripId !== 0) ? tripId : 0;
  const trip = freshId.current !== 0 ? (detail.data?.trip ?? null) : null;
  const questionKey = fareQuestionKey(trip);

  const deadline = useRef<FareDeadline | null>(null);
  const readAt = useRef(0);
  if (trip && questionKey && readAt.current !== detail.dataUpdatedAt) {
    readAt.current = detail.dataUpdatedAt;
    deadline.current = nextFareDeadline(
      deadline.current,
      questionKey,
      trip.fareConfirm?.secondsLeft ?? 0,
      performance.now(),
    );
  }

  const refresh = () => {
    if (!enabled) return;
    void trips.refetch({ cancelRefetch: false });
    if (tripId !== 0) void detail.refetch({ cancelRefetch: false });
  };
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      const inFront = isForegroundAppState(state);
      setActive(inFront);
      if (inFront) refreshRef.current();
    });
    return () => sub.remove();
  }, []);

  return {
    question:
      trip && questionKey && deadline.current && questionKey !== closedKey
        ? { key: questionKey, trip, deadline: deadline.current }
        : null,
    close: () => setClosedKey(questionKey),
    refresh,
  };
}
