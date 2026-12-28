/**
 * Pure helpers for "Export this driver's trips" on the admin driver detail
 * (Part 19, Task 50): the period choices in Manila days, the URL, the saved
 * filename and the wording of a failed download. Range rules are the Reports
 * page's (366 days at most, no future end day); the server re-checks them.
 */
import { manilaToday } from "./shift-checks"
import { presetRange, validateReportRange, type RangeResult } from "./reports"

export type DriverExportPeriod = "this-month" | "last-month" | "this-year" | "custom"
export type DriverExportFormat = "pdf" | "xlsx"

export const DRIVER_EXPORT_PERIODS: ReadonlyArray<{ value: DriverExportPeriod; label: string }> = [
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "this-year", label: "This year" },
  { value: "custom", label: "Custom" },
]

export const DRIVER_EXPORT_FORMATS: ReadonlyArray<{ value: DriverExportFormat; label: string }> = [
  { value: "pdf", label: "PDF" },
  { value: "xlsx", label: "Excel" },
]

export const DRIVER_EXPORT_BUTTON_LABEL = "Export this driver's trips"

/** The dates a preset stands for, in Manila time; `custom` has none of its own. */
export function driverExportRange(
  period: Exclude<DriverExportPeriod, "custom">,
  now: Date = new Date(),
): { from: string; to: string } {
  if (period === "this-year") {
    const today = manilaToday(now)
    return { from: `${today.slice(0, 4)}-01-01`, to: today }
  }
  return presetRange(period, now)
}

export function checkDriverExportRange(
  period: DriverExportPeriod,
  custom: { from: string; to: string },
  now: Date = new Date(),
): RangeResult {
  const dates = period === "custom" ? custom : driverExportRange(period, now)
  return validateReportRange(dates.from, dates.to, now)
}

/** `<base>/api/admin/drivers/<id>/trips/export?from=...&to=...&format=...`. `base` has no trailing slash. */
export function driverExportUrl(
  driverId: string,
  from: string,
  to: string,
  format: DriverExportFormat,
  base = "",
): string {
  const query = new URLSearchParams({ from, to, format })
  return `${base.replace(/\/+$/, "")}/api/admin/drivers/${encodeURIComponent(driverId)}/trips/export?${query.toString()}`
}

/** `move-trips-<yyyymmdd>-<yyyymmdd>.<ext>`, the same name the server sends. */
export function driverExportFallbackFilename(from: string, to: string, format: DriverExportFormat): string {
  return `move-trips-${from.replace(/-/g, "")}-${to.replace(/-/g, "")}.${format}`
}

/** The toast text for a failed download. */
export function driverExportErrorMessage(status: number | null, body: unknown): string {
  const serverMessage =
    body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
      ? ((body as { error: string }).error.trim() || null)
      : null
  if (status === null) return "Could not reach the server. Check your connection and try again."
  if (status === 404) return "This driver isn't in your area."
  if (status === 429) return serverMessage ?? "Too many downloads. Wait a while and try again."
  if (status === 403) return "Your account can't download trip histories."
  if (status === 400) return serverMessage ?? "Those dates can't be used for an export."
  if (status === 401) return "Your session has ended. Sign in again."
  return (status < 500 && serverMessage) || "The trip history could not be made. Try again in a moment."
}
