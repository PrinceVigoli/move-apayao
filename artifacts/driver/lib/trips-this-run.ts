/**
 * Trips this app run got from the server, per account (rule 16).
 *
 * A screen may act only on a trip the server sent in this app run, never on
 * the copy restored from the phone. `useSessionData` proves that with its own
 * fetch, so a screen that opens while the server does not answer knows
 * nothing, even when the screen before it loaded the trip seconds ago. This
 * list is that proof between screens. Emptied when the session ends.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
const loaded = new Set<string>();
const keyOf = (accountId: string, tripId: number) => `${accountId}:${tripId}`;

const LIVE = ["accepted", "arrived", "in_progress"];

export function noteTripLoaded(accountId: string | null | undefined, tripId: number): void {
  if (accountId) loaded.add(keyOf(accountId, tripId));
}

export function forgetTripsOfThisRun(): void {
  loaded.clear();
}

/**
 * The cached trip, if this account loaded it in this app run and the ride is
 * going on. An offer and a trip that is over wait for the server's answer.
 */
export function loadedLiveTrip<T extends { status: string }>(
  accountId: string | null | undefined,
  tripId: number,
  cached: T | undefined,
): T | undefined {
  if (!cached || !accountId || !loaded.has(keyOf(accountId, tripId))) return undefined;
  return LIVE.includes(cached.status) ? cached : undefined;
}
