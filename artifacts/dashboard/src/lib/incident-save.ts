import type { QueryClient } from "@tanstack/react-query"
import { getListIncidentsQueryKey, limited, updateIncident, type ListIncidentsResponse } from "@workspace/api-client-react"
import { changeLoaded } from "./change-loaded"
import type { NewStatus } from "./incidents-view"
import { GIVE_UP_MS } from "./request-error"

/** Saves the status of a report and puts the answer into every loaded list, so it shows even when the next load fails. */
export function saveStatus(queryClient: QueryClient) {
  const lists = { queryKey: getListIncidentsQueryKey() }
  return {
    mutationFn: ({ id, status }: { id: number; status: NewStatus }) =>
      limited((signal) => updateIncident(id, { status }, { signal }), GIVE_UP_MS),
    // Without internet it fails at once. A change that waits would be made much later, when nobody thinks of it.
    networkMode: "always" as const,
    onSuccess: ({ report }: Awaited<ReturnType<typeof updateIncident>>) => {
      changeLoaded(queryClient, lists, (list: ListIncidentsResponse) => ({
        ...list,
        reports: list.reports.map((row) => (row.id === report.id ? { ...row, ...report } : row)),
      }))
    },
    onSettled: () => void queryClient.invalidateQueries(lists),
  }
}
