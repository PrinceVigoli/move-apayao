import type { QueryClient } from "@tanstack/react-query";
import { getGetTripQueryKey, type GetTripQueryResult, type TripResponse, type TripStatus } from "@workspace/api-client-react";

/** A ride goes on in this order only. */
const STAGES: readonly TripStatus[] = ["matched", "accepted", "arrived", "in_progress", "completed"];

/**
 * Writes the server's answer to Arrived, Start or Finish into the trip in the
 * app's memory, so every screen goes on at once, also while the next read of
 * the trip hangs on a weak signal. An answer that comes late never takes back
 * what was read since. The caller reads the trip again after it, which also
 * stops a read from before the step.
 */
export const keepTripStep =
  (client: QueryClient, tripId: number) =>
  (answer: TripResponse): void => {
    client.setQueryData<GetTripQueryResult>(getGetTripQueryKey(tripId), (known) => {
      if (!known) return undefined;
      const now = STAGES.indexOf(known.trip.status);
      // A Wi-Fi sign-in page also comes with status 200.
      const next = STAGES.indexOf(answer?.trip?.status);
      return now >= 0 && next > now ? { ...known, trip: { ...known.trip, ...answer.trip } } : undefined;
    });
  };
