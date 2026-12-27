/**
 * "Fetched successfully at least once this app session" latch for gate
 * inputs (rule 16).
 *
 * A gate must not be decided from data restored from disk, so an input counts
 * only after its query has succeeded since mount. In TanStack Query v5 a
 * failed refetch sets status to "error" but keeps `data`. Once latched, the
 * input therefore keeps using that last good data, and one failed refetch on
 * weak signal never drops or defers a gate. The latch resets when the query
 * is disabled (signed out).
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

export interface QuerySnapshot<T> {
  data: T | undefined;
  isFetchedAfterMount: boolean;
  isSuccess: boolean;
}

export function nextSessionLatch<T>(latched: boolean, query: QuerySnapshot<T>, enabled: boolean): boolean {
  if (!enabled) return false;
  return latched || (query.isFetchedAfterMount && query.isSuccess && query.data !== undefined);
}

/**
 * The query, where only an answer from `sinceMs` on counts as fetched. Other
 * screens ask for the same lists, so the one at hand can be from before the
 * ride that is on now.
 */
export function answeredSince<T>(
  query: QuerySnapshot<T> & { dataUpdatedAt: number },
  sinceMs: number,
): QuerySnapshot<T> {
  return {
    data: query.data,
    isSuccess: query.isSuccess,
    isFetchedAfterMount: query.isFetchedAfterMount && query.dataUpdatedAt >= sinceMs,
  };
}

/** The query's data once latched this session, otherwise undefined. */
export function sessionData<T>(latched: boolean, query: QuerySnapshot<T>): T | undefined {
  return latched ? query.data : undefined;
}
