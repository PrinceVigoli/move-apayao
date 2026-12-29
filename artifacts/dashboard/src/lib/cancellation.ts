/**
 * Cancellation insights helpers (Part 23). Pure, so they are tested without
 * a browser.
 *
 * The dashboard is admin-only, so it shows the full reason, including a
 * passenger reason that blames the driver. That is the passenger's
 * statement, not a finding. Nothing here flags, scores or penalises anyone.
 *
 * The reason codes mirror `PassengerCancelReason`, `DriverCancelReason`,
 * `AdminCancelReason` and `SystemCancelReason` in the generated client (the
 * server's `lib/cancel-reasons.ts` is the source). `cancellation.test.ts`
 * ties this map to those enums, so a new server code fails the test until it
 * has a label here.
 */
import {
  AdminCancelReason,
  DriverCancelReason,
  PassengerCancelReason,
  SystemCancelReason,
} from "@workspace/api-client-react"

export type CancelActor = "passenger" | "driver" | "admin" | "system"

export const CANCEL_ACTOR_LABEL: Record<CancelActor, string> = {
  passenger: "Passenger",
  driver: "Driver",
  admin: "Admin",
  system: "System",
}

/** Admin-facing wording, one entry per code, in the Part 23 order. */
export const CANCEL_REASON_LABEL: Record<string, string> = {
  // Passenger
  changed_mind: "Changed their mind",
  wrong_pickup: "Wrong pickup",
  found_other_ride: "Found another ride",
  waited_too_long_for_match: "Waited too long for a match",
  driver_taking_too_long: "Driver taking too long",
  driver_not_moving: "Driver not moving",
  cannot_contact_driver: "Cannot contact driver",
  driver_asked_to_cancel: "Driver asked to cancel",
  safety_concern: "Safety concern",
  // Set by the server when the passenger does not take a higher fare; never picked from a list.
  fare_change_declined: "New fare not accepted",
  // Driver
  passenger_no_show: "Passenger no-show",
  passenger_asked_to_cancel: "Passenger asked to cancel",
  cannot_reach_pickup: "Cannot reach pickup (road, flood or unsafe)",
  vehicle_problem: "Vehicle problem",
  unsafe_passenger: "Unsafe passenger",
  wrong_pickup_location: "Wrong pickup location",
  driver_emergency: "Driver emergency",
  // Shared by passenger and driver
  other: "Other",
  // Admin
  admin_passenger_request: "Admin: passenger request",
  admin_driver_request: "Admin: driver request",
  admin_safety: "Admin: safety",
  admin_duplicate_booking: "Admin: duplicate booking",
  admin_other: "Admin: other",
  // System
  no_driver_found: "No driver found",
  offer_timeouts_exhausted: "No driver accepted in time",
  // Older rows and the force-close path
  admin_force_close: "Admin: force close",
  no_driver_available: "No driver available",
}

/** A readable fallback for a code this build has no label for. */
export function cancelReasonLabel(code: string | null | undefined): string {
  if (!code) return "No reason recorded"
  const known = CANCEL_REASON_LABEL[code]
  if (known) return known
  const spaced = code.replace(/_/g, " ").trim()
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : "No reason recorded"
}

export function cancelActorLabel(role: string | null | undefined): string {
  if (!role) return "Unknown"
  return CANCEL_ACTOR_LABEL[role as CancelActor] ?? role
}

/**
 * Who a cancelled trip's reason belongs to. `other` is in both the passenger
 * and driver sets, so it is shown under both.
 */
export const REASON_FILTER_GROUPS: { actor: CancelActor; reasons: string[] }[] = [
  { actor: "passenger", reasons: [...Object.values(PassengerCancelReason), "fare_change_declined"] },
  { actor: "driver", reasons: Object.values(DriverCancelReason) },
  { actor: "admin", reasons: [...Object.values(AdminCancelReason), "admin_force_close"] },
  { actor: "system", reasons: [...Object.values(SystemCancelReason), "no_driver_available"] },
]

/** Codes only older rows carry; shown as "(no longer used)" in the reason filter. */
export const LEGACY_REASON_CODES: readonly string[] = ["admin_force_close", "no_driver_available"]

/** Label for the reason dropdown. */
export function reasonFilterLabel(code: string): string {
  const label = cancelReasonLabel(code)
  return LEGACY_REASON_CODES.includes(code) ? `${label} (no longer used)` : label
}

export type TripListSource = "trips" | "analytics"

/**
 * Which endpoint feeds the Trips list. Only the unfiltered list uses `/trips`
 * (it has the rating join). Any status or cancel filter is applied by the
 * server through `/analytics/trips`, so the 50-row page is never filtered in
 * the browser. The analytics rows carry no rating.
 */
export function tripListSource(params: { status?: string; cancelledByRole?: string; cancelReasonCode?: string }): TripListSource {
  return params.status || params.cancelledByRole || params.cancelReasonCode ? "analytics" : "trips"
}

export type TripFilterInput = {
  status: string
  cancelledBy: string
  reason: string
}

export type TripFilterParams = {
  limit: number
  offset: number
  status?: string
  cancelledByRole?: CancelActor
  cancelReasonCode?: string
}

const ALL = "all"

/**
 * Query params for the trips list. A cancel filter means "cancelled trips",
 * so it forces the status; the server only fills the cancel columns on
 * cancelled trips anyway.
 */
export function buildTripFilterParams(
  input: TripFilterInput,
  page: { limit: number; offset: number },
): TripFilterParams {
  const cancelledByRole =
    input.cancelledBy !== ALL && input.cancelledBy in CANCEL_ACTOR_LABEL
      ? (input.cancelledBy as CancelActor)
      : undefined
  const cancelReasonCode = input.reason !== ALL && input.reason ? input.reason : undefined
  const params: TripFilterParams = { limit: page.limit, offset: page.offset }
  const cancelFilter = Boolean(cancelledByRole || cancelReasonCode)
  if (cancelFilter) params.status = "cancelled"
  else if (input.status !== ALL && input.status) params.status = input.status
  if (cancelledByRole) params.cancelledByRole = cancelledByRole
  if (cancelReasonCode) params.cancelReasonCode = cancelReasonCode
  return params
}

/** Query key part, so a filter change refetches. */
export function tripFilterKey(params: TripFilterParams): (string | number)[] {
  return [
    params.limit,
    params.offset,
    params.status ?? "",
    params.cancelledByRole ?? "",
    params.cancelReasonCode ?? "",
  ]
}

const MANILA_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

/** `YYYY-MM-DD` of an instant on the Manila calendar. */
export function manilaDate(date: Date): string {
  return MANILA_DATE.format(date)
}

/**
 * The window of `days` Manila days that ends today. The server counts Manila
 * days, so this does not use the browser's own time zone.
 */
export function manilaRangeFromDays(days: number, now: Date = new Date()): { startDate: string; endDate: string } {
  const endDate = manilaDate(now)
  const [y, m, d] = endDate.split("-").map(Number)
  const start = new Date(Date.UTC(y, m - 1, d - (Math.max(1, days) - 1)))
  return { startDate: start.toISOString().slice(0, 10), endDate }
}

/** A 0..1 rate as a percentage, one decimal; never NaN. */
export function formatCancelRate(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(rate)) return "0%"
  const pct = Math.round(rate * 1000) / 10
  return `${pct}%`
}

export type ReasonRow = { reason: string; label: string; count: number; share: number }

/** Reasons largest first (ties by label), with each one's share of the total. */
export function reasonRows(byReason: { reason: string; count: number }[], total: number): ReasonRow[] {
  return byReason
    .filter((r) => r.count > 0)
    .map((r) => ({
      reason: r.reason,
      label: cancelReasonLabel(r.reason),
      count: r.count,
      share: total > 0 ? r.count / total : 0,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}
