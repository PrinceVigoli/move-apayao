/**
 * Pure helpers for the Shift checks page (Part 15, Task 40). The server owns
 * the day's status (`GET /admin/shift-checks`); this file only labels, sorts,
 * counts and formats it. Dates are Manila calendar days, never the browser's.
 */
import { manilaDate } from "./cancellation"
import { matchesMunicipality, type MunicipalityFilter } from "./admin-access"

export type ShiftCheckStatus = "passed" | "failed" | "failed_then_passed" | "not_done"

export const SHIFT_CHECK_STATUSES: readonly ShiftCheckStatus[] = [
  "failed",
  "failed_then_passed",
  "not_done",
  "passed",
]

/** Neutral wording: no "unfit" labels (Part 15). */
export const SHIFT_STATUS_LABEL: Record<ShiftCheckStatus, string> = {
  passed: "Passed",
  failed: "Failed",
  failed_then_passed: "Failed then passed",
  not_done: "Not done",
}

export function statusLabel(status: string): string {
  return Object.hasOwn(SHIFT_STATUS_LABEL, status) ? SHIFT_STATUS_LABEL[status as ShiftCheckStatus] : status
}

/** Today's Manila date, `YYYY-MM-DD`. */
export function manilaToday(now: Date = new Date()): string {
  return manilaDate(now)
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** A real calendar date in `YYYY-MM-DD` form (rejects 2026-02-31). */
export function isValidDateParam(value: string): boolean {
  const m = DATE_RE.exec(value)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const parsed = new Date(Date.UTC(y, mo - 1, d))
  return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === mo - 1 && parsed.getUTCDate() === d
}

/** Dates are `YYYY-MM-DD`, so string order is date order. */
export function isFutureDate(value: string, now: Date = new Date()): boolean {
  return value > manilaToday(now)
}

/**
 * The `date` query param to send: the picked date when it is a real day that
 * is not in the future (Manila), otherwise today in Manila. Future dates are
 * clamped to today because no check can exist yet.
 */
export function shiftDateParam(picked: string | null | undefined, now: Date = new Date()): string {
  const today = manilaToday(now)
  if (!picked || !isValidDateParam(picked)) return today
  return picked > today ? today : picked
}

/** Failed first (most needs a look), then not done, then passed; name breaks ties. */
const STATUS_RANK: Record<ShiftCheckStatus, number> = {
  failed: 0,
  failed_then_passed: 1,
  not_done: 2,
  passed: 3,
}

interface SortableDriver {
  status: string
  fullName: string | null
}

export function sortShiftDrivers<T extends SortableDriver>(drivers: readonly T[]): T[] {
  const rank = (status: string) => (Object.hasOwn(STATUS_RANK, status) ? STATUS_RANK[status as ShiftCheckStatus] : 99)
  return [...drivers].sort((a, b) => {
    const byStatus = rank(a.status) - rank(b.status)
    if (byStatus !== 0) return byStatus
    return (a.fullName ?? "").localeCompare(b.fullName ?? "", "en", { sensitivity: "base" })
  })
}

export type ShiftCounts = Record<ShiftCheckStatus, number> & { total: number }

/** Counts per status for the drivers in the chosen town(s). */
export function countShiftStatuses(
  drivers: ReadonlyArray<{ status: string; municipality?: string | null }>,
  town: MunicipalityFilter,
): ShiftCounts {
  const counts: ShiftCounts = { passed: 0, failed: 0, failed_then_passed: 0, not_done: 0, total: 0 }
  for (const driver of drivers) {
    if (!matchesMunicipality(driver.municipality, town)) continue
    counts.total += 1
    if (Object.hasOwn(STATUS_RANK, driver.status)) counts[driver.status as ShiftCheckStatus] += 1
  }
  return counts
}

export type ShiftStatusFilter = "all" | ShiftCheckStatus

/** Drivers in the chosen town and (optionally) one status. */
export function filterShiftDrivers<T extends { status: string; municipality?: string | null }>(
  drivers: readonly T[],
  town: MunicipalityFilter,
  status: ShiftStatusFilter,
): T[] {
  return drivers.filter(
    (d) => matchesMunicipality(d.municipality, town) && (status === "all" || d.status === status),
  )
}

/** Item ids to the labels the server sent, in the given order; unknown ids show as-is. */
export function failedItemLabels(
  ids: readonly string[],
  items: ReadonlyArray<{ id: string; label: string }>,
): string[] {
  const byId = new Map(items.map((item) => [item.id, item.label]))
  return ids.map((id) => byId.get(id) ?? id)
}

const MANILA_CHECK_TIME = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  hour: "numeric",
  minute: "2-digit",
})

/** The time of a check on the Manila clock, or an em dash when there is none. */
export function formatCheckTime(iso: string | null | undefined): string {
  if (!iso) return "—"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "—"
  return `${MANILA_CHECK_TIME.format(d)} (Manila)`
}
