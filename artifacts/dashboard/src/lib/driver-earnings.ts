/**
 * Pure helpers for the driver Earnings tab (Part 18, Task 48). The server
 * (`GET /admin/drivers/:id/earnings` and `/work-summary`) owns every number;
 * this file only builds the period params, decides which breakdown lines to
 * show, and formats. Dates are Manila calendar days, never the browser's.
 */
import { isValidDateParam, manilaToday } from "./shift-checks"

export type EarningsPeriod = "today" | "week" | "month" | "custom"

/**
 * Query options for reads the server audits for a municipal admin (driver
 * earnings, work summary, driver detail; final review D-I2). A refetch is a
 * new audit row, so only a deliberate view fetches: never on window focus,
 * reconnect, or a remount (Radix unmounts the inactive tab), and a minute's
 * data is reused. The cache is kept (default gcTime) so switching tabs does
 * not refetch; sign-out clears it. "Retry" in the UI still refetches.
 */
export const AUDITED_READ_QUERY_OPTIONS = {
  staleTime: 60_000,
  gcTime: 5 * 60_000,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  refetchOnMount: false,
} as const

export const EARNINGS_PERIODS: readonly { value: EarningsPeriod; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
  { value: "custom", label: "Custom" },
]

/** The server's limit on a custom range, in days (inclusive). */
export const MAX_CUSTOM_DAYS = 92

/** Trips per page on the admin tab (the server allows 1 to 200). */
export const TRIPS_PAGE_SIZE = 50

export interface PeriodSelection {
  period: EarningsPeriod
  /** Custom only, `YYYY-MM-DD`. */
  from?: string
  to?: string
}

export interface PeriodParams {
  period: EarningsPeriod
  from?: string
  to?: string
}

export type PeriodResult = { ok: true; params: PeriodParams } | { ok: false; message: string }

const DAY_MS = 86_400_000

function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number)
  return Date.UTC(y!, m! - 1, d!) / DAY_MS
}

/** Days from `from` to `to`, both included. */
export function inclusiveDays(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from) + 1
}

/** The date `days` before `date` (`YYYY-MM-DD`). */
function shiftDate(date: string, days: number): string {
  return new Date((dayNumber(date) + days) * DAY_MS).toISOString().slice(0, 10)
}

/** Earliest `from` the server accepts for a given `to`. */
export function earliestCustomFrom(to: string): string {
  return shiftDate(to, -(MAX_CUSTOM_DAYS - 1))
}

/**
 * The query params for a picked period. Presets send only `period`. A custom
 * range needs two real dates: `to` later than today (Manila) is clamped to
 * today, `from` after `to` or a span over 92 days is refused with a message
 * (never silently shifted), so the server's 400 is not the user's first clue.
 */
export function buildPeriodParams(selection: PeriodSelection, now: Date = new Date()): PeriodResult {
  if (selection.period !== "custom") return { ok: true, params: { period: selection.period } }
  const { from, to } = selection
  if (!from || !to) return { ok: false, message: "Pick a start and an end date." }
  if (!isValidDateParam(from) || !isValidDateParam(to)) return { ok: false, message: "Enter real dates." }
  const today = manilaToday(now)
  const end = to > today ? today : to
  if (from > today) return { ok: false, message: "The start date can't be in the future." }
  if (from > end) return { ok: false, message: "The start date must be on or before the end date." }
  if (inclusiveDays(from, end) > MAX_CUSTOM_DAYS) {
    return { ok: false, message: `Pick at most ${MAX_CUSTOM_DAYS} days.` }
  }
  return { ok: true, params: { period: "custom", from, to: end } }
}

/** Money in pesos with 2 decimals, e.g. `₱1,234.50`; negatives as `-₱0.50`. */
export function formatPeso(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0
  const text = new Intl.NumberFormat("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
    Math.abs(safe),
  )
  const cents = Math.round(Math.abs(safe) * 100)
  return `${safe < 0 && cents !== 0 ? "-" : ""}₱${text}`
}

export function formatKm(km: number): string {
  return `${(Number.isFinite(km) ? km : 0).toFixed(1)} km`
}

/** "2 h 30 min", "45 min", "0 min". */
export function formatMinutes(minutes: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(minutes) ? minutes : 0))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

/** Hours online, or null so the field is hidden while online time isn't recorded. */
export function onlineHoursLabel(onlineMinutes: number | null | undefined): string | null {
  return onlineMinutes == null ? null : formatMinutes(onlineMinutes)
}

export interface BreakdownInput {
  base: number
  distance: number
  /** The part of `distance` for the driver's road to the pickup; missing from an older server. */
  pickupDistance?: number
  extraPassengers: number
  rounding: number
  minimumTopUp: number
  unexplained: number
}

export interface BreakdownLine {
  key: "base" | "pickupDistance" | "distance" | "extraPassengers" | "minimumTopUp" | "rounding" | "unexplained"
  label: string
  amount: number
}

/**
 * The lines to show for a fare breakdown (one trip or the period totals).
 * Base fare and Distance always show. When part of the distance pesos is for the
 * driver's road to the pickup, it is shown as "Driver to pickup" and the rest as
 * "Trip distance", so the lines still add up. Extra passengers, Minimum fare top-up and
 * Rounding are hidden when 0; "Other" shows only when `unexplained` is not 0
 * (the server could not explain that part, so it is never merged elsewhere).
 */
export function breakdownLines(b: BreakdownInput): BreakdownLine[] {
  const lines: BreakdownLine[] = [{ key: "base", label: "Base fare", amount: b.base }]
  const pickup = b.pickupDistance ?? 0
  if (isZero(pickup)) {
    lines.push({ key: "distance", label: "Distance", amount: b.distance })
  } else {
    lines.push({ key: "pickupDistance", label: "Driver to pickup", amount: pickup })
    lines.push({ key: "distance", label: "Trip distance", amount: Math.round((b.distance - pickup) * 100) / 100 })
  }
  if (!isZero(b.extraPassengers)) lines.push({ key: "extraPassengers", label: "Extra passengers", amount: b.extraPassengers })
  if (!isZero(b.minimumTopUp)) lines.push({ key: "minimumTopUp", label: "Minimum fare top-up", amount: b.minimumTopUp })
  if (!isZero(b.rounding)) lines.push({ key: "rounding", label: "Rounding", amount: b.rounding })
  if (!isZero(b.unexplained)) lines.push({ key: "unexplained", label: "Other", amount: b.unexplained })
  return lines
}

function isZero(amount: number): boolean {
  return Math.round(amount * 100) === 0
}

/** The km a trip's fare was quoted on, or null when there is none (a walk-up). */
export function quotedDistanceNote(trip: { routeKm: number | null; pickupKm?: number | null }): string | null {
  if (trip.routeKm == null) return null
  return trip.pickupKm == null
    ? `Route distance the fare was quoted on: ${formatKm(trip.routeKm)}`
    : `Fare quoted on: driver to pickup ${formatKm(trip.pickupKm)}, trip ${formatKm(trip.routeKm)}`
}

/** A trip id is unique only together with its source (app trip or walk-up). */
export function tripKey(trip: { source: string; id: number }): string {
  return `${trip.source}:${trip.id}`
}

/** Dashboard view for a driver: trikes get earnings, the e-jeep gets the work summary. */
export function earningsViewFor(serviceClass: string | null | undefined): "earnings" | "work" {
  return serviceClass === "ejeep" ? "work" : "earnings"
}

/** "Mon, 15 Dec" for a `YYYY-MM-DD` day (no time zone shift). */
export function formatDay(date: string): string {
  if (!isValidDateParam(date)) return date
  const [y, m, d] = date.split("-").map(Number)
  return new Intl.DateTimeFormat("en-PH", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(y!, m! - 1, d!)),
  )
}

/** "15 Dec 2026 – 21 Dec 2026", or one date when from = to. */
export function formatPeriodRange(period: { from: string; to: string }): string {
  const one = (date: string) => {
    if (!isValidDateParam(date)) return date
    const [y, m, d] = date.split("-").map(Number)
    return new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(
      new Date(Date.UTC(y!, m! - 1, d!)),
    )
  }
  return period.from === period.to ? one(period.from) : `${one(period.from)} – ${one(period.to)}`
}

/** Time of day in Manila, e.g. "3:05 PM", for an ISO instant. */
export function formatManilaTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return "—"
  return new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" }).format(date)
}

/** What to say about unmeasured trips or runs next to a km total, or null. */
export function unmeasuredNote(count: number, noun: "trip" | "run"): string | null {
  if (!count || count < 1) return null
  return `Distance counts measured ${noun}s only. ${count} ${noun}${count === 1 ? " was" : "s were"} not measured.`
}
