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
import { NOT_LOADED, loadState } from "@/lib/load-state"
import { feedHealth } from "@/lib/sos"
import { useSosNow } from "@/lib/sos-ticker"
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
  /** SOS that nobody has taken yet. */
  open: number
  /** SOS that somebody takes care of. */
  handling: number
  /** Whether the feed has loaded at least once. */
  loaded: boolean
}

function useSosCache() {
  return useListActiveSos({ query: { queryKey: getListActiveSosQueryKey(), enabled: false } })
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
 * Whether the SOS numbers can be trusted, by the rule of the banner's own
 * warning. Looks every second, so use it in a small component.
 */
export function useSosFeedOk(): boolean {
  const { isError, isPaused, dataUpdatedAt } = useSosCache()
  const now = useSosNow()
  const [mountedAt] = React.useState(() => Date.now())
  return feedHealth(isError, dataUpdatedAt, now, mountedAt, isPaused).ok
}

export function sosAttentionText(open: number, handling: number): string {
  const care = (more: string) => `${handling}${more} SOS ${handling === 1 ? "is" : "are"} being taken care of.`
  if (open === 0) return handling > 0 ? care("") : "No SOS now."
  const take = `Open ${open === 1 ? "it" : "each one"} and press "I take it".`
  return handling > 0 ? `${take} ${care(" more")}` : take
}

/** Unacknowledged open tracker alerts, from the shell's 60 s poll; null while they are not known. */
export function useTrackerAlertAttention(): { unacknowledged: number | null; failed: boolean } {
  const query = useListTrackerAlerts(TRACKER_ALERT_PARAMS, {
    query: { queryKey: getListTrackerAlertsQueryKey(TRACKER_ALERT_PARAMS), enabled: false },
  })
  const state = loadState(query)
  return {
    unacknowledged: state === "ready" ? (query.data?.unacknowledgedOpenCount ?? null) : null,
    failed: state === "failed" || state === "old",
  }
}

export interface AttentionItem {
  id: string
  icon: React.ElementType
  label: string
  /** null while it is not known: still loading, or `failed`. */
  count: number | null
  failed?: boolean
  /** Nothing waits, but somebody is still at work on one: not "All clear". */
  busy?: boolean
  /** Shown when count is 0. */
  clearText: string
  /** Shown next to a positive count. */
  detail: string
  href: string
  /** Tone when count > 0. */
  tone: StatusTone
}

function attentionLine(item: AttentionItem): string {
  if (item.count === null) return item.failed ? NOT_LOADED : "Loading…"
  return item.count > 0 ? item.detail : item.clearText
}

/** What waits, then what somebody is at work on, then the rest. */
function attentionRank(item: AttentionItem): number {
  return (item.count ?? 0) > 0 ? 0 : item.busy ? 1 : 2
}

/**
 * "Needs attention": one row per queue, each linking to the page that
 * resolves it. Rows with something waiting come first.
 */
export function AttentionPanel({
  items,
  title = "Needs attention",
  description = "What waits for the office. Each row opens its page.",
  className,
}: {
  items: AttentionItem[]
  title?: string
  description?: string
  className?: string
}) {
  const sorted = [...items].sort((a, b) => attentionRank(a) - attentionRank(b))

  return (
    <SectionCard
      title={title}
      description={description}
      flush
      className={className}
      actions={
        items.every((item) => item.count === 0 && !item.busy) ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-medium text-success">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            All clear
          </span>
        ) : null
      }
    >
      <ul className="divide-y">
        {sorted.map((item) => {
          const tone = item.busy && !item.count ? "warning" : countTone(item.count, item.tone)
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
                  <span className="block text-xs text-muted-foreground">{attentionLine(item)}</span>
                </span>
                {item.count === null && !item.failed ? (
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
