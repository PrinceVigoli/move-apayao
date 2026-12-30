import { cn } from "@/lib/utils"
import { countLabel } from "@/lib/nav"
import type { StatusTone } from "@/lib/status-display"
import { TONE_SOLID } from "./tone"

/**
 * A small count pill (nav items, tab labels, attention rows). Renders nothing
 * at 0. `label` is the full accessible text, e.g. "3 SOS not taken yet"; `title`
 * shows words to somebody who points at it.
 */
export function CountBadge({
  count,
  label,
  tone = "danger",
  title,
  className,
}: {
  count: number | null | undefined
  label: (text: string) => string
  tone?: StatusTone
  title?: string
  className?: string
}) {
  const text = countLabel(count)
  if (!text) return null
  return (
    <span
      aria-label={label(text)}
      title={title}
      role="img"
      className={cn(
        "inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none tabular-nums",
        TONE_SOLID[tone],
        className,
      )}
    >
      {text}
    </span>
  )
}
