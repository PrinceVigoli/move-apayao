/**
 * What waits for the office: one answer for the list on the first page, for the
 * numbers in the menu and for the number cards, so that they can't differ. Only
 * the page frame asks. SOS are not in it: every page asks for those every ten
 * seconds (lib/sos-list-query.ts).
 */
import type { QueryClient } from "@tanstack/react-query"
import { getAdminWaits, getGetAdminWaitsQueryKey, limited, useGetAdminWaits } from "@workspace/api-client-react"

export const WAITS_POLL_MS = 60_000

/** A question that hangs is given up, so that the page can say that the numbers are old. */
const ANSWER_LIMIT_MS = 15_000

/** Every reader uses these options, as with the list of SOS: React Query takes the ones that were set last. */
export const WAITS_QUERY = {
  queryKey: getGetAdminWaitsQueryKey(),
  queryFn: ({ signal }: { signal: AbortSignal }) => limited((s) => getAdminWaits({ signal: s }), ANSWER_LIMIT_MS, signal),
  // The next try comes in a minute, or sooner by lib/server-watch.ts.
  retry: false,
  networkMode: "always",
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
} as const

/** For the page frame: asks every minute, when this account may see what waits. */
export function useWaitsFeed(enabled: boolean): void {
  useGetAdminWaits({ query: { ...WAITS_QUERY, enabled, refetchInterval: WAITS_POLL_MS } })
}

/** For everybody else: reads the last answer and never asks. */
export function useWaits() {
  return useGetAdminWaits({ query: { ...WAITS_QUERY, enabled: false } })
}

/**
 * After every change that can take a line away or bring one, also when no
 * answer came: the change may be saved all the same.
 */
export function askWaitsAgain(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: WAITS_QUERY.queryKey })
}
