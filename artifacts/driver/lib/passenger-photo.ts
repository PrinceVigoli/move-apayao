/**
 * The passenger's photo on the ride's page: the driver looks for this person
 * at the pickup.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import { getGetTripPassengerPhotoQueryKey } from "@workspace/api-client-react";
import { LIVE_QUERY_TAG } from "./query-persist-rules";

const RUNNING = ["accepted", "arrived", "in_progress"];

/** Not this driver's ride, over, or a server that does not know the address: it stays so. */
const FINAL = [400, 403, 404, 409];

const statusOf = (error: unknown): number => {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return typeof status === "number" ? status : 0;
};

/**
 * One question per ride, and none after a no. The live tag keeps the photo in
 * the phone's memory only: it is never saved.
 */
export function passengerPhotoQuery(tripId: number, status: string | undefined) {
  const running = status !== undefined && RUNNING.includes(status);
  return {
    queryKey: [...getGetTripPassengerPhotoQueryKey(tripId), LIVE_QUERY_TAG],
    staleTime: Infinity,
    retry: (failures: number, error: unknown) => failures < 2 && !(statusOf(error) >= 400 && statusOf(error) < 500),
    enabled: (query: { state: { error: unknown } }) => running && !FINAL.includes(statusOf(query.state.error)),
  };
}
