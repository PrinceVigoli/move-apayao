import * as React from "react"
import { Link } from "wouter"
import { ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"
import type { StatusTone } from "@/lib/status-display"
import { TONE_EDGE, TONE_SOFT, TONE_TEXT } from "./tone"

export interface StatCardProps {
  label: React.ReactNode
  /** The figure. Never pass a fake 0 while loading: set `loading` instead. */
  value: React.ReactNode
  /** Small line under the value: what it counts, the period, a breakdown. */
  hint?: React.ReactNode
  icon?: React.ElementType
  /**
   * Colour by the data, not by the card: e.g. `countTone(open, "danger")`
   * (lib/status-display) so "Open incidents: 0" stays neutral.
   */
  tone?: StatusTone
  loading?: boolean
  /** Opens a page (e.g. the list behind the number). */
  href?: string
  /** Applies a filter on the same page. Use with `active`. */
  onClick?: () => void
  /** For filter cards: whether this card's filter is applied (aria-pressed). */
  active?: boolean
  className?: string
}

/**
 * A KPI tile. Plain by default; `href` makes it a link and `onClick` a toggle
 * button (aria-pressed from `active`), both with a visible focus ring.
 */
export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "neutral",
  loading = false,
  href,
  onClick,
  active,
  className,
}: StatCardProps) {
  const interactive = Boolean(href || onClick)
  // Spans only (display:block/flex): with `onClick` the body sits inside a
  // <button>, which may hold phrasing content only.
  const body = (
    <>
      <span className="flex items-start justify-between gap-3">
        <span className="text-sm font-medium text-muted-foreground">{label}</span>
        {Icon && (
          <span
            className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", TONE_SOFT[tone])}
            aria-hidden="true"
          >
            <Icon className="h-4 w-4" />
          </span>
        )}
      </span>
      <span className="mt-1 block">
        {loading ? (
          <span className="my-1 block h-8 w-24 animate-pulse rounded-md bg-muted/60" aria-hidden="true" />
        ) : (
          <span className={cn("block text-2xl font-bold tabular-nums tracking-tight md:text-3xl", TONE_TEXT[tone])}>
            {value}
          </span>
        )}
      </span>
      {hint && (
        <span className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{hint}</span>
          {interactive && <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
        </span>
      )}
      {loading && <span className="sr-only">Loading</span>}
    </>
  )

  const classes = cn(
    "relative flex flex-col overflow-hidden rounded-xl border border-card-border bg-card p-4 text-left text-card-foreground shadow-sm md:p-5",
    tone !== "neutral" && "before:absolute before:inset-y-0 before:left-0 before:w-1 before:content-['']",
    TONE_EDGE[tone],
    interactive &&
      "transition-[box-shadow,border-color] hover:border-foreground/20 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
    active && "border-primary ring-1 ring-primary",
    className,
  )

  if (href) {
    return (
      <Link href={href} className={classes}>
        {body}
      </Link>
    )
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} aria-pressed={active ?? undefined} className={classes}>
        {body}
      </button>
    )
  }
  return <div className={classes}>{body}</div>
}

/** A responsive grid of StatCards: 1 column on phones, up to `columns` on wide screens. */
export function StatGrid({
  columns = 4,
  className,
  children,
}: {
  columns?: 2 | 3 | 4
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-4 sm:grid-cols-2",
        columns === 3 && "lg:grid-cols-3",
        columns === 4 && "xl:grid-cols-4",
        className,
      )}
    >
      {children}
    </div>
  )
}
