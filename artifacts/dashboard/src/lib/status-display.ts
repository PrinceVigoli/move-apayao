/**
 * One place that turns a domain status into the label and colour tone the
 * dashboard shows (2026-12 admin refresh). Pure, so it is tested without
 * React. `StatusBadge` (components/status-badge.tsx) renders these.
 *
 * Rules:
 * - The label always carries the meaning; colour only reinforces it.
 * - danger = needs action now, warning = needs attention, success = done or
 *   healthy, info = in progress, neutral = closed / inactive / unknown.
 * - An unknown value shows as readable text (underscores to spaces, first
 *   letter upper case) with the neutral tone, never as a blank.
 */

export type StatusTone = "neutral" | "success" | "warning" | "danger" | "info" | "brand"

export interface StatusDisplay {
  label: string
  tone: StatusTone
}

type DisplayMap = Readonly<Record<string, StatusDisplay>>

export const STATUS_DISPLAY = {
  trip: {
    requested: { label: "Requested", tone: "warning" },
    matched: { label: "Matched", tone: "info" },
    accepted: { label: "Accepted", tone: "info" },
    arrived: { label: "Driver arrived", tone: "info" },
    in_progress: { label: "In progress", tone: "brand" },
    completing: { label: "Completing", tone: "brand" },
    completed: { label: "Completed", tone: "success" },
    cancelled: { label: "Cancelled", tone: "neutral" },
  },
  incidentStatus: {
    open: { label: "Open", tone: "danger" },
    reviewing: { label: "Reviewing", tone: "warning" },
    resolved: { label: "Resolved", tone: "success" },
  },
  incidentSeverity: {
    low: { label: "Low", tone: "info" },
    medium: { label: "Medium", tone: "warning" },
    high: { label: "High", tone: "danger" },
    critical: { label: "Critical", tone: "danger" },
  },
  application: {
    pending: { label: "Pending review", tone: "warning" },
    approved: { label: "Approved", tone: "success" },
    rejected: { label: "Rejected", tone: "danger" },
    revoked: { label: "Access revoked", tone: "neutral" },
  },
  fleetDriver: {
    available: { label: "Available", tone: "success" },
    on_trip: { label: "On a ride", tone: "info" },
    offline: { label: "Offline", tone: "neutral" },
  },
  // Neutral wording (Part 15): same labels as SHIFT_STATUS_LABEL.
  shiftCheck: {
    passed: { label: "Passed", tone: "success" },
    failed: { label: "Failed", tone: "warning" },
    failed_then_passed: { label: "Failed then passed", tone: "info" },
    not_done: { label: "Not done", tone: "neutral" },
  },
  fixedLoopRun: {
    scheduled: { label: "Scheduled", tone: "neutral" },
    boarding: { label: "Boarding", tone: "info" },
    on_route: { label: "On route", tone: "brand" },
    completed: { label: "Completed", tone: "success" },
    cancelled: { label: "Cancelled", tone: "neutral" },
  },
  subscription: {
    active: { label: "Active", tone: "success" },
    expired: { label: "Expired", tone: "neutral" },
    cancelled: { label: "Cancelled", tone: "neutral" },
  },
  feedback: {
    open: { label: "Open", tone: "warning" },
    reviewing: { label: "Reviewing", tone: "info" },
    resolved: { label: "Resolved", tone: "success" },
  },
  accountDeletion: {
    pending: { label: "Pending", tone: "warning" },
    reviewing: { label: "Reviewing", tone: "info" },
    completed: { label: "Completed", tone: "neutral" },
  },
  /** Charging stations ("active") and terminals ("open"). */
  facility: {
    open: { label: "Open", tone: "success" },
    closed: { label: "Closed", tone: "neutral" },
    active: { label: "Active", tone: "success" },
    inactive: { label: "Off", tone: "neutral" },
  },
  gisCandidate: {
    draft: { label: "Draft", tone: "neutral" },
    reviewing: { label: "Reviewing", tone: "info" },
    approved: { label: "Approved", tone: "success" },
    rejected: { label: "Rejected", tone: "danger" },
  },
  /** Staff roles on the tab All accounts. */
  role: {
    superadmin: { label: "Superadmin", tone: "brand" },
    admin: { label: "Admin", tone: "info" },
    municipal_admin: { label: "Municipal admin", tone: "info" },
    developer: { label: "Developer", tone: "neutral" },
    driver: { label: "Driver", tone: "neutral" },
    passenger: { label: "Passenger", tone: "neutral" },
  },
} as const satisfies Record<string, DisplayMap>

export type StatusDomain = keyof typeof STATUS_DISPLAY

/** "failed_then_passed" -> "Failed then passed". */
export function humanizeStatus(value: string): string {
  const text = value.replace(/[_.]+/g, " ").trim()
  if (!text) return "Unknown"
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** The label and tone for a status in a domain; unknown values are neutral. */
export function statusDisplay(domain: StatusDomain, value: string | null | undefined): StatusDisplay {
  if (value == null || value === "") return { label: "Unknown", tone: "neutral" }
  const map: DisplayMap = STATUS_DISPLAY[domain]
  return Object.hasOwn(map, value) ? map[value]! : { label: humanizeStatus(value), tone: "neutral" }
}

/**
 * The tone of a count shown as a KPI: `tone` only when the count is above 0,
 * else neutral. So "Open reports: 0" is not painted red.
 */
export function countTone(count: number | null | undefined, tone: StatusTone): StatusTone {
  return typeof count === "number" && count > 0 ? tone : "neutral"
}

/** Map the tracker page's existing chip tones onto the shared tones. */
export function toneFromChip(chip: "green" | "amber" | "red" | "slate" | "gray"): StatusTone {
  switch (chip) {
    case "green":
      return "success"
    case "amber":
      return "warning"
    case "red":
      return "danger"
    default:
      return "neutral"
  }
}
