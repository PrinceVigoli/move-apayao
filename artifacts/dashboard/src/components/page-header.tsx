import * as React from "react"
import { Link } from "wouter"
import { ChevronLeft } from "lucide-react"
import { cn } from "@/lib/utils"
import type { StatusTone } from "@/lib/status-display"
import { TONE_SOFT } from "./tone"

export interface PageHeaderProps {
  /** The page's only h1. Plain foreground colour on every page. */
  title: React.ReactNode
  /** Links to the pages that belong together with this one, right under the title. */
  tabs?: React.ReactNode
  /** One line under the title: what this page is for. */
  description?: React.ReactNode
  /** Optional icon in a small chip left of the title. */
  icon?: React.ElementType
  /** Chip tone; neutral by default. Use "danger" only for SOS. */
  iconTone?: StatusTone
  /**
   * Small muted line(s) under the description: scope ("Pudtol, Apayao service
   * area", "Kabugao only"), "Times are Manila time", "Updated 12 s ago".
   * Pass several items as an array; they are separated with a dot.
   */
  meta?: React.ReactNode | React.ReactNode[]
  /** Detail pages: a link back to the list ("Drivers", "SOS"). */
  back?: { href: string; label: string }
  /** Right-aligned actions. Put the page's one primary Button last. */
  actions?: React.ReactNode
  className?: string
  /** id for the h1, e.g. to label a region with aria-labelledby. */
  titleId?: string
}

/**
 * The standard top of every dashboard page: optional back link, h1, short
 * description, meta line and an actions slot that wraps under the title on
 * small screens. Pages must not add their own padding around it; the shell
 * already pads the content area.
 */
export function PageHeader({
  title,
  tabs,
  description,
  icon: Icon,
  iconTone = "neutral",
  meta,
  back,
  actions,
  className,
  titleId,
}: PageHeaderProps) {
  const metaItems = (Array.isArray(meta) ? meta : meta != null ? [meta] : []).filter(
    (item) => item != null && item !== false && item !== "",
  )

  return (
    <header className={cn("flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between", className)}>
      <div className="min-w-0 sm:flex-[1_1_20rem] space-y-1.5">
        {back && (
          <Link
            href={back.href}
            className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            {back.label}
          </Link>
        )}
        <div className="flex items-center gap-3">
          {Icon && (
            <span
              className={cn(
                "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg",
                TONE_SOFT[iconTone],
              )}
              aria-hidden="true"
            >
              <Icon className="h-5 w-5" />
            </span>
          )}
          <h1 id={titleId} className="min-w-0 text-2xl font-bold tracking-tight text-foreground md:text-3xl">
            {title}
          </h1>
        </div>
        {tabs && <div className="pt-1.5">{tabs}</div>}
        {description && <p className="max-w-3xl text-sm text-muted-foreground md:text-base">{description}</p>}
        {metaItems.length > 0 && (
          // The dots stand left of the edge that is cut off, so no line begins or ends with one.
          <div className="overflow-x-clip text-xs text-muted-foreground">
            <div className="-ml-5 flex flex-wrap items-center gap-y-1">
              {metaItems.map((item, index) => (
                <span key={index} className="flex min-w-0 items-center">
                  <span aria-hidden="true" className="w-5 shrink-0 text-center">
                    ·
                  </span>
                  <span className="inline-flex min-w-0 items-center gap-1">{item}</span>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
      {/* Wraps under the title when it does not fit beside it, never overflows. */}
      {actions && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}
