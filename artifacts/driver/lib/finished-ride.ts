/**
 * The ride this driver just finished, for one line on the C-trike Home
 * ("₱67 received"). Only in memory: a new start of the app knows nothing of it.
 */
export interface FinishedRide {
  tripId: number;
  /** What the driver took in cash; null when the trip has no fare. */
  fareAmount: number | null;
  /** Date.now() when it was finished. Today's sum counts only if it was read later. */
  finishedAt: number;
}

/** How long Home shows the line, counted from when Home is in front. */
export const FINISHED_RIDE_MS = 8_000;

let ride: FinishedRide | null = null;
const listeners = new Set<() => void>();

const put = (next: FinishedRide | null) => {
  if (next === ride) return;
  ride = next;
  for (const listener of listeners) listener();
};

export const showFinishedRide = (next: FinishedRide): void => put(next);
export const clearFinishedRide = (): void => put(null);
export const getFinishedRide = (): FinishedRide | null => ride;

/** For useSyncExternalStore. */
export function subscribeFinishedRide(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The finished trip's page, with "Rate the passenger" open. */
export const ratePassengerPath = (tripId: number): string => `/trip/${tripId}?rate=1`;
