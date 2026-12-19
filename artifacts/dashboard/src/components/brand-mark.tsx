import { cn } from "@/lib/utils"

/**
 * The MOVE Apayao mark and name, one markup for the sidebar, the mobile
 * header and the sign-in page. `onDark` for the dark sidebar.
 */
export function BrandMark({
  showName = true,
  subtitle,
  onDark = false,
  className,
}: {
  showName?: boolean
  subtitle?: string
  onDark?: boolean
  className?: string
}) {
  return (
    <span className={cn("flex min-w-0 items-center gap-2.5", className)}>
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground shadow-sm"
        aria-hidden="true"
      >
        M
      </span>
      {!showName && <span className="sr-only">MOVE Apayao</span>}
      {showName && (
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="truncate text-base font-bold tracking-tight">
            MOVE <span className={onDark ? "text-sidebar-primary" : "text-primary-strong"}>Apayao</span>
          </span>
          {subtitle && (
            <span className={cn("truncate text-[11px] font-medium", onDark ? "text-sidebar-foreground/55" : "text-muted-foreground")}>
              {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  )
}
