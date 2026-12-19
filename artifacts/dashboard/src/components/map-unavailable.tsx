import { MapPinOff } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * Shown in place of a Google map when this dashboard build has no browser
 * map key. User-facing copy; the variable name is only a small detail for
 * the technical team.
 */
export function MapUnavailable({
  className,
  title = "Map unavailable",
}: {
  className?: string
  title?: string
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
        Maps are not set up on this dashboard yet. Everything else on this page still works. Please contact the
        technical team.
      </p>
      <p className="text-[11px] text-muted-foreground/80">
        Missing setting: <code className="font-mono">VITE_GOOGLE_MAPS_BROWSER_API_KEY</code>
      </p>
    </div>
  )
}
