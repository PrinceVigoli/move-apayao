import { useEffect, useState } from "react"
import { getListActiveSosQueryKey, useListActiveSos } from "@workspace/api-client-react"
import { WifiOff } from "lucide-react"
import { feedHealth, sosPollDue } from "@/lib/sos"
import { useSosNow } from "@/lib/sos-ticker"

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
  const query = useListActiveSos({
    query: {
      queryKey: getListActiveSosQueryKey(),
      refetchOnWindowFocus: true,
      retry: 1,
    },
  })
  // A fetch paused while offline is still in flight (final review D minor
  // 3): refetching it each tick only cancels and restarts it.
  const now = usePollOnSosClock(
    { ...query, isFetching: query.isFetching || query.fetchStatus === "paused" },
    drive,
  )
  // When this view started waiting: a first load that hangs past 30 s warns.
  const [mountedAt] = useState(() => Date.now())
  const health = feedHealth(query.isError, query.dataUpdatedAt, now, mountedAt, query.fetchStatus === "paused")
  return { ...query, now, health }
}

/**
 * The "SOS feed not updating" strip. Renders nothing while the feed is
 * healthy. An alert: an admin relying on the screen must learn at once that
 * SOS may be missing.
 */
export function SosFeedWarning({ message, className = "" }: { message: string | null; className?: string }) {
  if (!message) return null
  return (
    <div
      role="alert"
      className={`flex items-center gap-2 border-b border-warning/40 bg-warning/15 px-4 py-2 text-sm font-medium text-foreground md:px-8 ${className}`}
    >
      <WifiOff className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <span>
        {message}. An SOS may be missing here. This page tries again every 10 seconds. If this stays, check your
        connection or sign in again.
      </span>
    </div>
  )
}
