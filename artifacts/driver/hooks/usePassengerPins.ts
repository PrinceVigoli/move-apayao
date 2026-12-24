import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getPassengerMapPins, type PassengerMapPin } from "@workspace/api-client-react";
import { freshPins } from "@/lib/booked-near";

/**
 * Where the booked passengers of this trip are, from those who share it. Only
 * what is fresh, and only in memory: never kept on the phone (rule 8).
 */
export function usePassengerPins(runId: number | null, enabled: boolean): PassengerMapPin[] {
  const pins = useQuery({
    queryKey: ["passenger-pickup-map", runId],
    queryFn: () => getPassengerMapPins(runId ?? 0),
    enabled: enabled && runId !== null,
    refetchInterval: 5_000,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  // Old pins go also when the requests fail or the app was in the background.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return enabled ? freshPins(pins.data?.passengers, now) : [];
}
