import { replaceEqualDeep, type QueryClient, type QueryFilters } from "@tanstack/react-query"

/**
 * Puts a saved change into every loaded list that `filters` finds. It says
 * nothing about the rest of the list: that stays as old as it is, also when the
 * newest reading of it did not work. `setQueryData` would call all of it new.
 * What is equal stays the same object, or a map would fit its line again.
 * Read the lists again right after it.
 */
export function changeLoaded<T>(queryClient: QueryClient, filters: QueryFilters, change: (old: T) => T | undefined): void {
  for (const query of queryClient.getQueryCache().findAll(filters)) {
    const old = query.state.data as T | undefined
    const next = old === undefined ? undefined : change(old)
    if (next !== undefined) query.setState({ data: replaceEqualDeep(old, next) })
  }
}

/**
 * Reads lists again after a change, also when its answer got lost. A reading that
 * is on its way can be from before the change, so it is stopped: the first one of
 * a page would otherwise be waited for and count as the newest.
 */
export function readAgain(queryClient: QueryClient, filters: QueryFilters): void {
  void queryClient.cancelQueries(filters)
  void queryClient.invalidateQueries(filters)
}
