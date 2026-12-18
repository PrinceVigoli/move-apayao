import type { TrackerStatus } from "@workspace/api-client-react"

export type ChipTone = "green" | "amber" | "red" | "slate" | "gray"

/** "5m", "3h 10m", "2d 4h". Under a minute reads "under 1m". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return "under 1m"
  const totalMin = Math.floor(ms / 60_000)
  if (totalMin < 60) return `${totalMin}m`
  const hours = Math.floor(totalMin / 60)
  if (hours < 24) {
    const min = totalMin % 60
    return min === 0 ? `${hours}h` : `${hours}h ${min}m`
  }
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours === 0 ? `${days}d` : `${days}d ${remHours}h`
}

/** Relative "last seen" text; null input reads "Never". */
export function formatRelativeSeen(iso: string | null, now: number): string {
  if (!iso) return "Never"
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return "Never"
  const ms = Math.max(0, now - t)
  if (ms < 60_000) return "just now"
  return `${formatDuration(ms)} ago`
}

export function trackerStatusChip(
  status: TrackerStatus,
  lastSeenAt: string | null,
  now: number,
): { label: string; tone: ChipTone } {
  switch (status) {
    case "online":
      return { label: "Online", tone: "green" }
    case "silent": {
      const t = lastSeenAt ? Date.parse(lastSeenAt) : NaN
      return {
        label: Number.isNaN(t) ? "Silent" : `Silent for ${formatDuration(Math.max(0, now - t))}`,
        tone: "red",
      }
    }
    case "power_cut":
      return { label: "Power cut", tone: "red" }
    case "never_reported":
      return { label: "Never reported", tone: "amber" }
    case "inactive":
      return { label: "Inactive", tone: "gray" }
    default:
      return { label: String(status), tone: "gray" }
  }
}

export const CHIP_CLASSES: Record<ChipTone, string> = {
  green: "bg-green-100 text-green-800 border-green-200",
  amber: "bg-amber-100 text-amber-800 border-amber-200",
  red: "bg-red-100 text-red-800 border-red-200",
  slate: "bg-slate-100 text-slate-800 border-slate-200",
  gray: "bg-muted text-muted-foreground border-border",
}

export function formatVoltage(volts: number | null): string {
  return volts === null || !Number.isFinite(volts) ? "—" : `${volts.toFixed(1)} V`
}

export function vehiclePositionUrl(lat: number | null, lon: number | null): string | null {
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null
  return `https://www.google.com/maps?q=${lat},${lon}`
}

/** Badge text: hidden at 0, capped at 99+. */
export function badgeLabel(count: number | undefined): string | null {
  if (!count || count <= 0) return null
  return count > 99 ? "99+" : String(count)
}

export const ALERT_KIND_LABEL = {
  silent: "Tracker silent",
  power_cut: "Power cut",
} as const
