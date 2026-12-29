import { WifiOff } from "lucide-react"

/** Over what is still shown while the server can't be reached: how old it is, and that nobody has to press anything. */
export function ServerAway({ since }: { since: string }) {
  return (
    <div
      role="alert"
      className="flex items-center gap-2 rounded-md border border-warning/40 bg-warning/15 px-4 py-2 text-sm font-medium"
    >
      <WifiOff className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <p>{`This page can't reach the server. What you see is from ${since}. It tries again by itself.`}</p>
    </div>
  )
}
