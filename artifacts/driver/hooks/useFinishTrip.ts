import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  getGetEarningsQueryKey,
  getGetMyEarningsQueryKey,
  getGetTripQueryKey,
  getListTripsQueryKey,
  useCompleteTrip,
  type Trip,
  type GetTripQueryResult,
  type ListTripsQueryResult,
  type TripStatus,
} from "@workspace/api-client-react";
import type { FinishTripSheetProps } from "@/components/FinishTripSheet";
import { offerTripsQueryKey } from "@/components/RideOfferWatcher";
import { usePageInFront } from "@/hooks/usePageInFront";
import { useScreenVisible } from "@/hooks/useTripChat";
import {
  finishRefused,
  finishedInList,
  forgetFinishPress,
  noteFinishPress,
  takeFinishPress,
} from "@/lib/finish-press";
import { showFinishedRide } from "@/lib/finished-ride";
import { finishFailure, sendTripStep } from "@/lib/trip-stage";
import { keepTripStep } from "@/lib/trip-step-cache";

/**
 * Finishing a trip, the same on the trip and the navigation screen: `open`
 * shows the sheet with the cash to collect, `sheet` is its props.
 */
export function useFinishTrip(
  tripId: number,
  input: {
    /** Rule 16: the trip as fetched this session. */
    trip: Trip | undefined;
    /** Its status now, or undefined when it cannot be read. */
    readAgain: () => Promise<TripStatus | undefined>;
    /** This driver took the cash and the ride is finished: on to Home. */
    onFinished: () => void;
  },
): { open: () => void; busy: boolean; sheet: FinishTripSheetProps } {
  const queryClient = useQueryClient();
  const completeTrip = useCompleteTrip();
  const inFlight = useRef(false);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The server's answer to the press: finished. */
  const [answered, setAnswered] = useState(false);
  const inFront = usePageInFront();
  const visible = useScreenVisible();
  const status = input.trip?.status;
  const inProgress = status === "in_progress";

  // Both earnings views count this trip.
  const refreshEarnings = () => {
    queryClient.invalidateQueries({ queryKey: getGetEarningsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetMyEarningsQueryKey() });
  };
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
    queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
    refreshEarnings();
  };

  // On a weak signal the server may finish the trip after the driver was told
  // there is no answer: the next read of the trip shows it.
  const lastStatus = useRef(status);
  useEffect(() => {
    const was = lastStatus.current;
    lastStatus.current = status;
    if (was === "in_progress" && status === "completed") refreshEarnings();
    // Both pages of the ride can be open: the one the driver looks at takes him
    // Home, never one under the chat or a new ride request.
    if (!visible || !(answered || status === "completed")) return;
    const press = takeFinishPress(tripId);
    if (!press) return;
    setAsked(false);
    const listKey = offerTripsQueryKey();
    queryClient.setQueryData<ListTripsQueryResult>(
      listKey,
      (list) => list && { ...list, trips: finishedInList(list.trips, tripId) },
      { updatedAt: queryClient.getQueryState(listKey)?.dataUpdatedAt },
    );
    refresh();
    showFinishedRide({ tripId, fareAmount: press.cash, finishedAt: Date.now() });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    input.onFinished();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, answered, visible]);

  const confirm = async () => {
    if (inFlight.current || !inProgress) return;
    inFlight.current = true;
    noteFinishPress(tripId, input.trip?.fareAmount ?? null);
    setBusy(true);
    setError(null);
    try {
      const result = await sendTripStep({
        send: () => completeTrip.mutateAsync({ id: tripId }).then(keepTripStep(queryClient, tripId)),
        known: () => queryClient.getQueryData<GetTripQueryResult>(getGetTripQueryKey(tripId))?.trip.status,
        readAgain: input.readAgain,
        wanted: "completed",
      });
      if (result.done) {
        setAsked(false);
        setAnswered(true);
        return;
      }
      refresh();
      if (finishRefused(result.error, result.status)) forgetFinishPress(tripId);
      const why = finishFailure(result.error, result.status);
      if (why === null) setAsked(false);
      else setError(why);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return {
    open: () => {
      if (!inProgress) return;
      setError(null);
      setAsked(true);
    },
    busy,
    sheet: {
      // While busy the trip may already read as completed: stay until it is told.
      visible: inFront && asked && (inProgress || busy),
      fareAmount: input.trip?.fareAmount ?? null,
      busy,
      error,
      onConfirm: () => void confirm(),
      onClose: () => setAsked(false),
    },
  };
}
