/** Stands under a number that did not load. The number itself is "—", never 0. */
export const NOT_LOADED = "Could not be loaded."

/** The parts of a query result that decide what a page may say about it. */
export interface LoadLike {
  data: unknown
  isError: boolean
  isPaused: boolean
  errorUpdateCount: number
}

/**
 * "loading" until the first answer, then "ready". "failed": there is no answer
 * to show. "old": there is one, but the newest try did not work.
 *
 * Without internet the browser sends nothing, so a query has no error either:
 * it is only paused. A page that looks at the error alone then says "nothing here".
 */
export function loadState(query: LoadLike): "loading" | "ready" | "failed" | "old" {
  const trouble = query.isError || query.isPaused
  if (query.data !== undefined) return trouble ? "old" : "ready"
  // Each new try of a query without an answer counts as "pending" again.
  return trouble || query.errorUpdateCount > 0 ? "failed" : "loading"
}
