/**
 * "Fetched successfully at least once this app session" latch for gate
 * inputs (rule 16).
 *
 * A gate must not be decided from data restored from disk, so an input counts
 * only after its query has succeeded since mount. In TanStack Query v5 a
 * failed refetch sets status to "error" but keeps `data`. Once latched, the
 * input therefore keeps using that last good data, and one failed refetch on
 * weak signal never drops or defers a gate. The latch resets when the query
 * is disabled (signed out, gone offline).
 *
 * Re-arming: `isFetchedAfterMount` stays true across a disable and re-enable
 * of a mounted query, so after a re-enable the old cached data would latch at
 * once. The hook therefore passes `armedAt` (when the query was last
 * enabled), and only data updated at or after that time latches.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

export interface QuerySnapshot<T> {
  data: T | undefined;
  isFetchedAfterMount: boolean;
  isSuccess: boolean;
  /** TanStack's dataUpdatedAt (ms). Needed only when `armedAt` is used. */
  dataUpdatedAt?: number;
}

export function nextSessionLatch<T>(
  latched: boolean,
  query: QuerySnapshot<T>,
  enabled: boolean,
  armedAt = 0,
): boolean {
  if (!enabled) return false;
  if (latched) return true;
  const freshEnough = armedAt <= 0 || (query.dataUpdatedAt ?? 0) >= armedAt;
  return query.isFetchedAfterMount && query.isSuccess && query.data !== undefined && freshEnough;
}

/**
 * When the latch was armed: unchanged while enabled, `now` on a disabled to
 * enabled transition after mount, 0 while disabled. The first enable at
 * mount keeps 0, because `isFetchedAfterMount` already covers it.
 */
export function nextArmedAt(prev: { enabled: boolean; armedAt: number } | null, enabled: boolean, now: number): number {
  if (!enabled) return 0;
  if (prev === null) return 0;
  return prev.enabled ? prev.armedAt : now;
}

/** The query's data once latched this session, otherwise undefined. */
export function sessionData<T>(latched: boolean, query: QuerySnapshot<T>): T | undefined {
  return latched ? query.data : undefined;
}
