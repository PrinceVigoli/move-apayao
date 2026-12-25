import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetTripQueryKey,
  getListTripsQueryKey,
  useArriveTrip,
  type GetTripQueryResult,
  type TripStatus,
} from "@workspace/api-client-react";
import { arriveFailure, rereadAfterArrive, sendTripStep } from "@/lib/trip-stage";
import { keepTripStep } from "@/lib/trip-step-cache";

/**
 * "I've arrived at pickup", the same on the trip and the navigation screen.
 * `readAgain`: the trip's status now, or undefined when it cannot be read.
 */
export function useArriveStep(
  tripId: number,
  readAgain: () => Promise<TripStatus | undefined>,
): { send: () => void; busy: boolean } {
  const queryClient = useQueryClient();
  const arriveTrip = useArriveTrip();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  // An answer that comes after the driver left the screen says nothing.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const send = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await sendTripStep({
        send: () => arriveTrip.mutateAsync({ id: tripId }).then(keepTripStep(queryClient, tripId)),
        known: () => queryClient.getQueryData<GetTripQueryResult>(getGetTripQueryKey(tripId))?.trip.status,
        readAgain,
        wanted: "arrived",
        reread: rereadAfterArrive,
      });
      queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
      queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
      if (result.done || left.current) return;
      const why = arriveFailure(result.error, result.status);
      if (why !== null) Alert.alert("Could not confirm arrival", why);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return { send: () => void send(), busy };
}
