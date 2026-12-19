import * as React from "react"
import { cn } from "@/lib/utils"
import { statusDisplay, type StatusDomain, type StatusTone } from "@/lib/status-display"
import { Badge } from "./ui/badge"
import { TONE_BADGE_VARIANT, TONE_SOLID } from "./tone"

export interface ToneBadgeProps extends React.HTMLAttributes<HTMLDivElement> {
  tone: StatusTone
  /** Optional leading icon (lucide component). */
  icon?: React.ElementType
  /** A small coloured dot before the label. */
  dot?: boolean
}

/** A soft, token-coloured pill. Use when the label is not a domain status. */
export function ToneBadge({ tone, icon: Icon, dot = false, className, children, ...props }: ToneBadgeProps) {
  return (
    <Badge variant={TONE_BADGE_VARIANT[tone]} className={className} {...props}>
      {dot && <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_SOLID[tone])} aria-hidden="true" />}
      {Icon && <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />}
      {children}
    </Badge>
  )
}

export interface StatusBadgeProps extends Omit<ToneBadgeProps, "tone" | "children"> {
  /** Which status map to use (lib/status-display STATUS_DISPLAY). */
  domain: StatusDomain
  /** The raw API value, e.g. "in_progress". Unknown values show readable and neutral. */
  status: string | null | undefined
  /** Override the label (keep the tone), e.g. "Cancelled by driver". */
  label?: React.ReactNode
}

/** The label and colour for a domain status, the same on every page. */
export function StatusBadge({ domain, status, label, ...props }: StatusBadgeProps) {
  const display = statusDisplay(domain, status)
  return (
    <ToneBadge tone={display.tone} {...props}>
      {label ?? display.label}
    </ToneBadge>
  )
}
