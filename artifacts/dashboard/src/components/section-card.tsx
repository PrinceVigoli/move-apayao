import * as React from "react"
import { cn } from "@/lib/utils"

export interface SectionCardProps extends Omit<React.HTMLAttributes<HTMLElement>, "title"> {
  /** Section heading (an h2 by default, so the outline is h1 > h2). */
  title?: React.ReactNode
  description?: React.ReactNode
  /**
   * Buttons or a count shown right of the title. When there is not room
   * beside the title they wrap onto their own line instead of overflowing.
   */
  actions?: React.ReactNode
  /**
   * Search and filter controls: a full-width row under the title, so a wide
   * filter bar never squeezes the heading. Prefer this over `actions` for
   * more than one or two controls.
   */
  toolbar?: React.ReactNode
  /** Heading level; use 3 only for a card nested inside another section. */
  headingLevel?: 2 | 3
  /**
   * Remove the content padding, for tables and maps that run edge to edge.
   * The header keeps its padding and gets a bottom border.
   */
  flush?: boolean
  /** Small line under the content (row counts, "Showing the latest 50"). */
  footer?: React.ReactNode
  contentClassName?: string
}

/**
 * A titled block on a page: a Card with an h2 header, optional actions and a
 * content area. Use it for every section instead of CardHeader + CardTitle
 * (an h3) or a bold paragraph.
 */
export function SectionCard({
  title,
  description,
  actions,
  toolbar,
  headingLevel = 2,
  flush = false,
  footer,
  className,
  contentClassName,
  children,
  ...props
}: SectionCardProps) {
  const headingId = React.useId()
  const Heading = headingLevel === 3 ? "h3" : "h2"
  const hasHeader = title != null || description != null || actions != null || toolbar != null

  return (
    <section
      className={cn("overflow-hidden rounded-xl border border-card-border bg-card text-card-foreground shadow-sm", className)}
      aria-labelledby={title != null ? headingId : undefined}
      {...props}
    >
      {hasHeader && (
        <div
          className={cn("space-y-3 px-5 pt-5 md:px-6", flush ? "border-b pb-4" : "pb-4")}
        >
          {(title != null || description != null || actions != null) && (
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
              <div className="min-w-0 sm:flex-[1_1_16rem] space-y-1">
                {title != null && (
                  <Heading id={headingId} className="text-base font-semibold leading-tight tracking-tight">
                    {title}
                  </Heading>
                )}
                {description && <p className="text-sm text-muted-foreground">{description}</p>}
              </div>
              {actions && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div>}
            </div>
          )}
          {toolbar && <div className="flex min-w-0 flex-wrap items-center gap-2">{toolbar}</div>}
        </div>
      )}
      <div className={cn(flush ? "" : cn("px-5 pb-5 md:px-6", !hasHeader && "pt-5"), contentClassName)}>{children}</div>
      {footer && (
        <div className="border-t bg-surface-sunken px-5 py-2.5 text-xs text-muted-foreground md:px-6">{footer}</div>
      )}
    </section>
  )
}
