/** Stands under a number that did not load. The number itself is "—", never 0. */
export const NOT_LOADED = "Could not be loaded."

export type LoadState = "loading" | "ready" | "failed" | "old"

/** The parts of a query result that decide what a page may say about it. */
export interface LoadLike {
  data: unknown
  isError: boolean
  errorUpdateCount: number
}

/**
 * "loading" until the first answer, then "ready". "failed": there is no answer
 * to show. "old": there is one, but the newest try did not work. No query waits
 * in silence for the internet (lib/query-client.ts), so a try that did not work
 * always shows as an error.
 */
export function loadState(query: LoadLike): LoadState {
  if (query.data !== undefined) return query.isError ? "old" : "ready"
  // Each new try of a query without an answer counts as "pending" again.
  return query.isError || query.errorUpdateCount > 0 ? "failed" : "loading"
}
