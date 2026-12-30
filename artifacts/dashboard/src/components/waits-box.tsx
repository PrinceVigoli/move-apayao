import { ArrowRight, Clock3 } from "lucide-react"
import { Link } from "wouter"
import { cn } from "@/lib/utils"
import { useWaits } from "@/lib/waits-query"
import { menuNumbers, type MenuNumber } from "@/lib/what-waits"
import { Button } from "./ui/button"

/** An SOS has the red line on top of every page and needs no box. */
const NO_SOS = { open: 0, handling: 0 }

/** What waits at this address, in the words of the menu; null when nothing waits or it is not known. */
export function useWaiting(address: string): MenuNumber | null {
  return menuNumbers(useWaits().data, NO_SOS)[address] ?? null
}

const LOOK: Record<MenuNumber["tone"], { box: string; sign: string }> = {
  warning: { box: "border-warning/30 bg-warning/10", sign: "bg-warning/15 text-warning" },
  danger: { box: "border-destructive/30 bg-destructive/5", sign: "bg-destructive/10 text-destructive-strong" },
}

/**
 * The entry in the menu carries a number, but it opens a page that shows
 * everything. This box above the list says what is counted there, and its link
 * shows exactly that. Nothing when `waiting` is null.
 */
export function WaitsBox({
  waiting,
  detail,
  href,
  action,
}: {
  waiting: MenuNumber | null
  detail?: string
  href: string
  action: string
}) {
  if (!waiting) return null
  const look = LOOK[waiting.tone]
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between",
        look.box,
      )}
    >
      <div className={cn("flex gap-3", detail ? "items-start" : "items-center")}>
        <span
          className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", look.sign)}
          aria-hidden="true"
        >
          <Clock3 className="h-5 w-5" />
        </span>
        <div>
          <p className="font-semibold">{waiting.label}</p>
          {detail && <p className="text-sm text-muted-foreground">{detail}</p>}
        </div>
      </div>
      <Button asChild className="h-11 gap-2 self-start sm:h-10 sm:self-auto">
        {/* The page stays open but the box goes, and the keyboard would go with it. */}
        <Link
          href={href}
          onClick={() => document.getElementById("main-content")?.focus({ preventScroll: true })}
          aria-label={`${action}: ${waiting.label}`}
        >
          {action}
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </Button>
    </div>
  )
}
