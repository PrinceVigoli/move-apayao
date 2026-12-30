import { useState } from "react"
import { useListActiveSos } from "@workspace/api-client-react"
import type { LoadState } from "@/lib/load-state"
import { feedHealth } from "@/lib/sos"
import { SOS_LIST_QUERY } from "@/lib/sos-list-query"
import { useSosNow } from "@/lib/sos-ticker"

/*
 * The SOS for the menu and the first page, read ONLY from the list that the
 * SosBanner on top of every page asks for every 10 s. These observers are
 * `enabled: false`, so they never send a request by themselves; they re-render
 * when the banner's poll updates the cache.
 */

export interface SosAttention {
  /** SOS that nobody has taken yet. */
  open: number
  /** SOS that somebody takes care of. */
  handling: number
  /** Whether the feed has loaded at least once. */
  loaded: boolean
}

function useSosCache() {
  return useListActiveSos({ query: { ...SOS_LIST_QUERY, enabled: false } })
}

export function useSosAttention(): SosAttention {
  const { data } = useSosCache()
  const items = data?.items ?? []
  return {
    open: items.filter((item) => item.status === "open").length,
    handling: items.filter((item) => item.status === "reviewing").length,
    loaded: data !== undefined,
  }
}

/**
 * The list with its state, by the rule of the banner's own warning
 * (components/sos-feed.tsx): "old" also when it is older than 30 seconds, and
 * "failed" also when no answer has come for so long. Looks every second, so
 * use it in a small component.
 */
export function useSosList() {
  const query = useSosCache()
  const now = useSosNow()
  const [mountedAt] = useState(() => Date.now())
  // Before the first answer each new try counts as "loading" again, and the news would go away for a moment.
  const failing = query.isError || (query.data === undefined && query.errorUpdateCount > 0)
  const { ok } = feedHealth(failing, query.dataUpdatedAt, now, mountedAt)
  const state: LoadState = query.data === undefined ? (ok ? "loading" : "failed") : ok ? "ready" : "old"
  return { query, state, now }
}

/** Whether the SOS numbers can be trusted. Looks every second too. */
export function useSosFeedOk(): boolean {
  const { state } = useSosList()
  return state === "ready" || state === "loading"
}
