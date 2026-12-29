import type { QueryClient } from "@tanstack/react-query"
import {
  getGetAdminDriverQueryKey,
  getListDriverApplicationsQueryKey,
  type AdminDriverDetail,
  type AdminDriverDetailResponse,
  type DriverApplicationsResponse,
} from "@workspace/api-client-react"
import type { LiveDriversResponse } from "./fleet"

/**
 * A change of a driver was saved, but the lists are only being read again: on
 * a slow line that takes long. Until they come they show the change too, or a
 * window that is opened again would offer the old value as the right one.
 */
export function showDriverChange(
  queryClient: QueryClient,
  userId: string,
  change: Partial<Pick<AdminDriverDetail, "municipality" | "serviceClass" | "approvalStatus">>,
): void {
  const put = <T>(queryKey: readonly unknown[], next: (old: T) => T) =>
    queryClient.setQueryData<T>(
      queryKey,
      (old) => old && next(old),
      // Everything else in the list is still as old as it was.
      { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt },
    )
  const inRows = <Row extends { userId: string }>(rows: Row[]) =>
    rows.map((row) => (row.userId === userId ? { ...row, ...change } : row))
  put<LiveDriversResponse>(["admin-drivers-live"], (old) => ({ ...old, drivers: inRows(old.drivers) }))
  put<DriverApplicationsResponse>(getListDriverApplicationsQueryKey(), (old) => ({ ...old, applications: inRows(old.applications) }))
  put<AdminDriverDetailResponse>(getGetAdminDriverQueryKey(userId), (old) => ({ ...old, driver: { ...old.driver, ...change } }))
}
