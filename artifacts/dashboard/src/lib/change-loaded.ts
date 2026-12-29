import type { QueryClient, QueryFilters } from "@tanstack/react-query"

/**
 * Puts a saved change into every loaded list that `filters` finds. It says
 * nothing about the rest of the list: that stays as old as it is, also when the
 * newest reading of it did not work. `setQueryData` would call all of it new.
 * Read the lists again right after it.
 */
export function changeLoaded<T>(queryClient: QueryClient, filters: QueryFilters, change: (old: T) => T | undefined): void {
  for (const query of queryClient.getQueryCache().findAll(filters)) {
    const old = query.state.data as T | undefined
    if (old !== undefined) query.setState({ data: change(old) })
  }
}
