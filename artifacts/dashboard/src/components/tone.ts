import type { StatusTone } from "@/lib/status-display"

/**
 * Tailwind classes per status tone, built only from theme tokens (index.css).
 * Keep the full class names literal here so Tailwind can find them.
 */

/** Soft chip: tinted background + text-safe colour. Icons, small pills. */
export const TONE_SOFT: Record<StatusTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  success: "bg-success/10 text-success",
  warning: "bg-warning/10 text-warning",
  danger: "bg-destructive/10 text-destructive-strong",
  info: "bg-info/10 text-info",
  brand: "bg-primary/10 text-primary-strong",
}

/** Solid fill with its foreground. Count badges, dots. */
export const TONE_SOLID: Record<StatusTone, string> = {
  neutral: "bg-muted-foreground text-background",
  success: "bg-success text-success-foreground",
  warning: "bg-warning text-warning-foreground",
  // destructive-strong in light mode: white on the base red is only ~3.8:1.
  danger: "bg-destructive-strong text-white dark:bg-destructive",
  info: "bg-info text-info-foreground",
  brand: "bg-primary text-primary-foreground",
}

/** Text only (values, inline notes). */
export const TONE_TEXT: Record<StatusTone, string> = {
  neutral: "text-foreground",
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive-strong",
  info: "text-info",
  brand: "text-primary-strong",
}

/** A card's emphasis when its tone is not neutral: a left accent bar. */
export const TONE_EDGE: Record<StatusTone, string> = {
  neutral: "",
  success: "before:bg-success",
  warning: "before:bg-warning",
  danger: "before:bg-destructive",
  info: "before:bg-info",
  brand: "before:bg-primary",
}

/** Badge variant (components/ui/badge.tsx) per tone. */
export const TONE_BADGE_VARIANT = {
  neutral: "neutral",
  success: "success",
  warning: "warning",
  danger: "danger",
  info: "info",
  brand: "brand",
} as const satisfies Record<StatusTone, string>
