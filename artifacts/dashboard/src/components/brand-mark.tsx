import { cn } from "@/lib/utils"
import { MoveSign } from "./move-sign"

/**
 * The sign and the name of MOVE Apayao, one markup for the menu, the head of
 * the page on a phone and the sign-in page. `onDark` for the dark menu.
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
      <MoveSign className={cn("h-8 w-8 shrink-0 rounded-[7px]", !onDark && "ring-1 ring-border")} />
      {!showName && <span className="sr-only">MOVE Apayao</span>}
      {showName && (
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="truncate text-base font-bold tracking-tight">
            MOVE <span className={onDark ? "text-sidebar-primary" : "text-primary-strong"}>Apayao</span>
          </span>
          {subtitle && (
            <span className={cn("truncate text-[11px] font-medium", onDark ? "text-sidebar-foreground/65" : "text-muted-foreground")}>
              {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  )
}
