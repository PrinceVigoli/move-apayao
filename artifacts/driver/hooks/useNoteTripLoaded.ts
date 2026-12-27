import { useEffect } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { noteTripLoaded } from "@/lib/trips-this-run";

/** `sessionTrip`: the trip as this screen itself fetched it (useSessionData). */
export function useNoteTripLoaded(tripId: number, sessionTrip: unknown): void {
  const accountId = useAuth().user?.id;
  const known = !!sessionTrip;
  useEffect(() => {
    if (known) noteTripLoaded(accountId, tripId);
  }, [known, accountId, tripId]);
}
