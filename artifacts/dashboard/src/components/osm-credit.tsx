import { cn } from "@/lib/utils"

/** Our place names come from OpenStreetMap, whose licence asks for this line wherever one is shown. */
export function OsmCredit({ className }: { className?: string }) {
  return (
    <a
      href="https://www.openstreetmap.org/copyright"
      target="_blank"
      rel="noreferrer"
      className={cn("text-xs text-muted-foreground underline-offset-4 hover:underline", className)}
    >
      © OpenStreetMap
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}
