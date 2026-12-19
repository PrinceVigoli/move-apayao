import * as React from "react"
import { Link } from "wouter"
import {
  getListActiveSosQueryKey,
  getListTrackerAlertsQueryKey,
  useListActiveSos,
  useListTrackerAlerts,
} from "@workspace/api-client-react"
import { AlertTriangle, CheckCircle2, ChevronRight, Radio, Siren } from "lucide-react"
import { cn } from "@/lib/utils"
import { countTone, type StatusTone } from "@/lib/status-display"
import { SectionCard } from "./section-card"
import { Skeleton } from "./ui/skeleton"
import { TONE_SOFT, TONE_TEXT } from "./tone"

/*
 * Attention counts read ONLY from caches the dashboard already fills:
 * - the active-SOS feed, polled every 10 s by the global SosBanner;
 * - the open tracker alerts, polled every 60 s by the shell.
 * These observers are `enabled: false`, so they never send a request of their
 * own; they re-render when the banner's / shell's poll updates the cache.
 */

const TRACKER_ALERT_PARAMS = { status: "open" as const }

export interface SosAttention {
  /** Unacknowledged SOS (the banner's "open"). */
  open: number
  /** Acknowledged, still being handled. */
  handling: number
  /** Whether the feed has loaded at least once. */
  loaded: boolean
}

export function useSosAttention(): SosAttention {
  const { data } = useListActiveSos({
    query: { queryKey: getListActiveSosQueryKey(), enabled: false },
  })
  const items = data?.items ?? []
  return {
    open: items.filter((item) => item.status === "open").length,
    handling: items.filter((item) => item.status === "reviewing").length,
    loaded: data !== undefined,
  }
}

/** Unacknowledged open tracker alerts, from the shell's 60 s poll. */
export function useTrackerAlertAttention(): { unacknowledged: number; loaded: boolean } {
  const { data } = useListTrackerAlerts(TRACKER_ALERT_PARAMS, {
    query: { queryKey: getListTrackerAlertsQueryKey(TRACKER_ALERT_PARAMS), enabled: false },
  })
  return { unacknowledged: data?.unacknowledgedOpenCount ?? 0, loaded: data !== undefined }
}

export interface AttentionItem {
  id: string
  icon: React.ElementType
  label: string
  /** null while unknown (still loading or not available). */
  count: number | null
  /** Shown when count is 0. */
  clearText: string
  /** Shown next to a positive count. */
  detail?: string
  href: string
  /** Tone when count > 0. */
  tone: StatusTone
  loading?: boolean
}

/**
 * "Needs attention": one row per queue, each linking to the page that
 * resolves it. Rows with something waiting come first.
 */
export function AttentionPanel({
  items,
  title = "Needs attention",
  description = "Live queues. Each row opens the page where it is handled.",
  className,
}: {
  items: AttentionItem[]
  title?: string
  description?: string
  className?: string
}) {
  const sorted = [...items].sort((a, b) => Number((b.count ?? 0) > 0) - Number((a.count ?? 0) > 0))
  const waiting = items.filter((item) => (item.count ?? 0) > 0).length

  return (
    <SectionCard
      title={title}
      description={description}
      flush
      className={className}
      actions={
        waiting === 0 && items.every((item) => item.count !== null) ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-medium text-success">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            All clear
          </span>
        ) : null
      }
    >
      <ul className="divide-y">
        {sorted.map((item) => {
          const tone = countTone(item.count, item.tone)
          const Icon = item.icon
          return (
            <li key={item.id}>
              <Link
                href={item.href}
                className="group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-surface-sunken focus-visible:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:px-6"
              >
                <span
                  className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", TONE_SOFT[tone])}
                  aria-hidden="true"
                >
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{item.label}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {item.loading || item.count === null
                      ? "Checking…"
                      : item.count > 0
                        ? (item.detail ?? "Open the page to handle them")
                        : item.clearText}
                  </span>
                </span>
                {item.loading ? (
                  <Skeleton className="h-6 w-8" aria-hidden="true" />
                ) : (
                  <span className={cn("text-xl font-bold tabular-nums", item.count ? TONE_TEXT[tone] : "text-muted-foreground")}>
                    {item.count ?? "—"}
                  </span>
                )}
                <ChevronRight
                  className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </Link>
            </li>
          )
        })}
      </ul>
    </SectionCard>
  )
}

/** Default icons for the standard attention rows. */
export const ATTENTION_ICONS = { sos: Siren, trackers: Radio, incidents: AlertTriangle } as const
