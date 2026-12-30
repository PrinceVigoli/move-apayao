/**
 * What waits for the office: one answer for the list on the first page, for the
 * numbers in the menu and for the number cards, so that they can't differ. Only
 * the page frame asks. SOS are not in it: every page asks for those every ten
 * seconds (lib/sos-list-query.ts).
 */
import { useEffect, useRef } from "react"
import type { QueryClient } from "@tanstack/react-query"
import { getAdminWaits, getGetAdminWaitsQueryKey, useGetAdminWaits } from "@workspace/api-client-react"
import { askTwice } from "./ask-twice"
import { readAgain } from "./change-loaded"
import { loadState, type LoadLike, type LoadState } from "./load-state"
import { serverNow } from "./sos-words"

export const WAITS_POLL_MS = 60_000

/** A page that is opened now must not show less than its own list, which is read at the same moment. */
const FRESH_MS = 10_000

/** Three questions that nobody asked: the tab was hidden or the computer slept. */
export const OLD_MS = 180_000

/** A question that hangs is given up, so that the page can say that the numbers are old. */
const ANSWER_LIMIT_MS = 15_000

/** Every reader uses these options, as with the list of SOS: React Query takes the ones that were set last. */
export const WAITS_QUERY = {
  queryKey: getGetAdminWaitsQueryKey(),
  queryFn: ({ signal }: { signal: AbortSignal }) => askTwice((s) => getAdminWaits({ signal: s }), ANSWER_LIMIT_MS, signal),
  // The next try comes in a minute, or sooner by lib/server-watch.ts.
  retry: false,
  networkMode: "always",
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
} as const

/**
 * For the page frame: asks every minute when this account may see what waits,
 * and also when another `page` is opened. Somebody else can have done it since.
 */
export function useWaitsFeed(enabled: boolean, page: string): void {
  const { dataUpdatedAt, refetch } = useGetAdminWaits({
    query: { ...WAITS_QUERY, enabled, refetchInterval: WAITS_POLL_MS },
  })
  const shown = useRef(page)
  useEffect(() => {
    if (shown.current === page) return
    shown.current = page
    if (enabled && Date.now() - dataUpdatedAt > FRESH_MS) void refetch({ cancelRefetch: false })
  }, [page, enabled, dataUpdatedAt, refetch])
}

/** For everybody else: reads the last answer and never asks. */
export function useWaits() {
  return useGetAdminWaits({ query: { ...WAITS_QUERY, enabled: false } })
}

/** The server's clock now: the one of the office computer can be wrong. Until the first answer there is only that one. */
export function useServerNow(): Date {
  const { data, dataUpdatedAt } = useWaits()
  return new Date(serverNow(data && { serverTime: data.checkedAt }, dataUpdatedAt, Date.now()))
}

/**
 * As `loadState`, but an answer from long ago is "old" too, also when no try has
 * failed: nobody asks in a hidden tab, and "Nothing waits for you" from last
 * night must not stand there in the morning.
 */
export function waitsState(query: LoadLike & { dataUpdatedAt: number }, now: number): LoadState {
  const state = loadState(query)
  return state === "ready" && now - query.dataUpdatedAt > OLD_MS ? "old" : state
}

/**
 * After every change that can take a line away or bring one, also when it was
 * refused or no answer came: somebody else was faster, or it is saved all the same.
 */
export function askWaitsAgain(queryClient: QueryClient): void {
  readAgain(queryClient, { queryKey: WAITS_QUERY.queryKey })
}
