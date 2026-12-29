import type { QueryClient } from "@tanstack/react-query"
import {
  getGetAdminDriverQueryKey,
  getListDriverApplicationsQueryKey,
  type AdminDriverDetail,
  type AdminDriverDetailResponse,
  type DriverApplicationsResponse,
} from "@workspace/api-client-react"
import { changeLoaded } from "./change-loaded"
import type { LiveDriversResponse } from "./fleet"

/**
 * A change of a driver was saved, but the lists are only being read again: on
 * a slow line that takes long. Until they come they show the change too, or a
 * window that is opened again would offer the old value as the right one.
 */
export function showDriverChange(
  queryClient: QueryClient,
  userId: string,
  change: Partial<Pick<AdminDriverDetail, "municipality" | "serviceClass" | "approvalStatus" | "reviewReason" | "reviewedAt">>,
): void {
  const inRows = <Row extends { userId: string }>(rows: Row[]) =>
    rows.map((row) => (row.userId === userId ? { ...row, ...change } : row))
  changeLoaded(queryClient, { queryKey: ["admin-drivers-live"] }, (old: LiveDriversResponse) => ({ ...old, drivers: inRows(old.drivers) }))
  changeLoaded(queryClient, { queryKey: getListDriverApplicationsQueryKey() }, (old: DriverApplicationsResponse) => ({
    ...old,
    applications: inRows(old.applications),
  }))
  changeLoaded(queryClient, { queryKey: getGetAdminDriverQueryKey(userId) }, (old: AdminDriverDetailResponse) => ({
    ...old,
    driver: { ...old.driver, ...change },
  }))
}
