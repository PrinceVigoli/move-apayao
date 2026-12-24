import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  getGetEarningsQueryKey,
  getGetMyEarningsQueryKey,
  getGetTripQueryKey,
  getListTripsQueryKey,
  useCompleteTrip,
  type Trip,
  type TripStatus,
} from "@workspace/api-client-react";
import type { FinishTripSheetProps } from "@/components/FinishTripSheet";
import { finishFailure, sendTripStep } from "@/lib/trip-stage";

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
    onFinished: () => void;
  },
): { open: () => void; busy: boolean; sheet: FinishTripSheetProps } {
  const queryClient = useQueryClient();
  const completeTrip = useCompleteTrip();
  const inFlight = useRef(false);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inProgress = input.trip?.status === "in_progress";

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
    queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
    // Both earnings views count this trip.
    queryClient.invalidateQueries({ queryKey: getGetEarningsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetMyEarningsQueryKey() });
  };

  const confirm = async () => {
    if (inFlight.current || !inProgress) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await sendTripStep({
        send: () => completeTrip.mutateAsync({ id: tripId }),
        readAgain: input.readAgain,
        wanted: "completed",
      });
      refresh();
      if (result.done) {
        setAsked(false);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
        input.onFinished();
        return;
      }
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
      visible: asked && (inProgress || busy),
      fareAmount: input.trip?.fareAmount ?? null,
      busy,
      error,
      onConfirm: () => void confirm(),
      onClose: () => setAsked(false),
    },
  };
}
