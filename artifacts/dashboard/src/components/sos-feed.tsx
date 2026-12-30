import { useEffect, useState } from "react"
import { useListActiveSos } from "@workspace/api-client-react"
import { Wifi, WifiOff } from "lucide-react"
import { SteadyText } from "@/components/sos-sound-line"
import { feedHealth, sosPollDue } from "@/lib/sos"
import { SOS_LIST_QUERY } from "@/lib/sos-list-query"
import { useSosNow } from "@/lib/sos-ticker"
import { serverNow } from "@/lib/sos-words"

/**
 * Re-runs `refetch` every 10 s from the shared SOS clock (a Web Worker
 * timer, so background tabs keep polling) instead of React Query's
 * page-timer `refetchInterval`.
 */
export function usePollOnSosClock(
  query: { dataUpdatedAt: number; errorUpdatedAt: number; isFetching: boolean; refetch: () => unknown },
  enabled: boolean,
): number {
  const now = useSosNow()
  const { dataUpdatedAt, errorUpdatedAt, isFetching, refetch } = query
  useEffect(() => {
    if (enabled && sosPollDue({ now, dataUpdatedAt, errorUpdatedAt, isFetching })) void refetch()
  }, [enabled, now, dataUpdatedAt, errorUpdatedAt, isFetching, refetch])
  return now
}

/**
 * The active-SOS feed (`GET /admin/sos/active`) with its health. Only the
 * global banner drives the poll (`drive`); other views read the same cache.
 */
export function useSosFeed({ drive }: { drive: boolean }) {
  const query = useListActiveSos({ query: SOS_LIST_QUERY })
  const now = usePollOnSosClock(query, drive)
  // When this view started waiting: a first load that hangs past 30 s warns.
  const [mountedAt] = useState(() => Date.now())
  // Before the first answer each new try counts as "loading" again, and the warning would go away for a moment.
  const failing = query.isError || (query.data === undefined && query.errorUpdateCount > 0)
  const health = feedHealth(failing, query.dataUpdatedAt, now, mountedAt, (at) =>
    serverNow(query.data, query.dataUpdatedAt, at),
  )
  return { ...query, now, health }
}

/**
 * The strip "The SOS list is from 1:30 AM"; nothing while the feed is healthy.
 * An alert: an admin relying on the screen must learn at once that SOS may be
 * missing. `over`: the list is up to date again and the strip is about to go.
 */
export function SosFeedWarning({ message, over }: { message: string | null; over: boolean }) {
  const Icon = over ? Wifi : WifiOff
  const sentence = `${message}. An SOS may be missing here. This page keeps trying by itself. If this stays, check your internet connection. Do not sign out: without a connection you cannot sign in again.`
  return (
    // Always in the page: an open window hides everything behind it from a
    // screen reader, except places like this that were there before it.
    <div role="alert" aria-live="assertive">
      {message && (
        <div className="flex items-center gap-2 border-b border-warning/40 bg-warning/15 px-4 py-2 text-sm font-medium text-foreground md:px-8">
          <Icon className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <SteadyText texts={[sentence]}>{over ? "The SOS list is up to date again." : sentence}</SteadyText>
        </div>
      )}
    </div>
  )
}
