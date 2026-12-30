import { useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { loadState, type LoadLike, type LoadState } from "@/lib/load-state"
import { OLD_MS, askWaitsAgain, useWaits } from "@/lib/waits-query"

interface ListQuery extends LoadLike {
  dataUpdatedAt: number
  isFetching: boolean
  isFetchedAfterMount: boolean
  refetch: (options?: { cancelRefetch?: boolean }) => unknown
}

interface ListNumbers {
  /** Where the number of this list stands in the answer of what waits. */
  part: "reports" | "rides" | "applications" | "trackers" | "deletions" | "feedback"
  /** How many of the list this number counts, whatever the filters hide. Null when the list does not hold them all. */
  counted: number | null
  /** How many rows stand on the page. */
  shown: number
}

/**
 * `loadState` for a list whose number stands in the menu and on the first page.
 * List and number are two questions, so one of them can know more. When they
 * differ, the older one is asked again at once, and not in half a minute.
 *
 * Until then an empty list does not say "nothing" next to a number: it counts as
 * "loading", or as "failed" when it can't be read. An empty list from an earlier
 * look, or from before the night, counts as "loading" too while it is read again.
 */
export function useListState(list: ListQuery, { part, counted, shown }: ListNumbers): LoadState {
  const queryClient = useQueryClient()
  const { data: waits, dataUpdatedAt: numberAt, isFetching: isCounting } = useWaits()
  // Missing when it is not for this account, null when it could not be checked.
  const number = waits?.[part]?.count
  const differs = list.data !== undefined && counted !== null && number !== undefined && counted !== number
  const isBehind = differs && list.dataUpdatedAt < numberAt

  const { refetch } = list
  useEffect(() => {
    if (isBehind) void refetch({ cancelRefetch: false })
  }, [isBehind, numberAt, refetch])

  // Once for the same two numbers: if they should never agree, they must not ask each other for ever.
  const askedFor = useRef("")
  const both = differs ? `${counted} ${number}` : ""
  useEffect(() => {
    if (!both) askedFor.current = ""
    if (!both || isBehind || isCounting || askedFor.current === both) return
    askedFor.current = both
    askWaitsAgain(queryClient)
  }, [both, isBehind, isCounting, queryClient])

  const state = loadState(list)
  if (shown > 0 || counted !== 0) return state
  if (state === "old" && number) return "failed"
  const isReadAgain = list.isFetching && (!list.isFetchedAfterMount || Date.now() - list.dataUpdatedAt > OLD_MS)
  return state === "ready" && (isBehind || isReadAgain) ? "loading" : state
}
