import type * as React from "react"
import { MapPinOff } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * Shown in place of a Google map when this dashboard was built without
 * VITE_GOOGLE_MAPS_BROWSER_API_KEY.
 */
export function MapUnavailable({
  className,
  title = "Map unavailable",
  children,
}: {
  className?: string
  title?: string
  /** Optional content under the message, e.g. coordinates and an external map link. */
  children?: React.ReactNode
}) {
  return (
    <div
      role="note"
      className={cn(
        "flex h-full min-h-[12rem] w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-surface-sunken p-6 text-center",
        className,
      )}
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-muted text-muted-foreground" aria-hidden="true">
        <MapPinOff className="h-5 w-5" />
      </span>
      <p className="font-semibold">{title}</p>
      <p className="max-w-sm text-sm text-muted-foreground">
        The map is not set up yet. Everything else on this page still works. Ask the technical team to switch it on.
      </p>
      {children}
    </div>
  )
}
