/**
 * Pure helpers for the Reports page (Part 9, Task 20): the report list, the
 * date-range presets, range checks, the download URL, the saved filename and
 * the wording of a failed download. Dates are Asia/Manila calendar days,
 * never the browser's. The server re-checks every rule; this only spares the
 * admin a round trip and a rate-limited request.
 */
import { hasWellnessAccess, type WellnessAccessSubject } from "./admin-access"
import { isValidDateParam, manilaToday } from "./shift-checks"

export const REPORT_PATH = "/reports"
export const REPORT_MAX_DAYS = 366

export type ReportKey = "trips" | "drivers" | "ejeep-runs" | "safety" | "sustainability" | "wellness-stats"
export type ReportFormat = "xlsx" | "pdf"

export interface ReportCard {
  key: ReportKey
  title: string
  description: string
}

export const REPORTS: readonly ReportCard[] = [
  {
    key: "trips",
    title: "Trips and ridership",
    description: "Every trike trip and E-jeep reservation in the period, with totals by service.",
  },
  {
    key: "drivers",
    title: "Driver and vehicle performance",
    description: "Trips, kilometres, recorded fares and ratings for each driver and vehicle.",
  },
  {
    key: "ejeep-runs",
    title: "E-jeep runs and loops",
    description: "Each scheduled run with its load, no-shows, walk-ins and kilometres.",
  },
  {
    key: "safety",
    title: "Incidents, feedback and tracker alerts",
    description: "Incidents, low ratings, complaints and comments, app feedback and tracker outages.",
  },
  {
    key: "sustainability",
    title: "Environmental impact (estimated)",
    description: "Estimated energy use and emissions avoided, based on the factors on file.",
  },
  {
    key: "wellness-stats",
    title: "Wellness statistics (anonymous)",
    description:
      "Monthly heart-rate statistics across E-jeep drivers, for DOST reporting. Whole, finished months only, so choose Last month or a custom range that covers one; groups with fewer than 3 drivers are hidden.",
  },
]

/**
 * The cards the signed-in account sees. Wellness statistics only for those
 * with wellness access (a superadmin, or an `admin` with the grant); never a
 * municipal admin or a developer. The server re-checks on download (403).
 */
export function visibleReports(user: WellnessAccessSubject | null | undefined): readonly ReportCard[] {
  return hasWellnessAccess(user) ? REPORTS : REPORTS.filter((r) => r.key !== "wellness-stats")
}

export const FORMAT_EXTENSION: Record<ReportFormat, string> = { xlsx: "xlsx", pdf: "pdf" }

export type RangePreset = "this-month" | "last-month" | "last-7" | "custom"

export const RANGE_PRESETS: ReadonlyArray<{ value: RangePreset; label: string }> = [
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "last-7", label: "Last 7 days" },
  { value: "custom", label: "Custom" },
]

const DAY_MS = 86_400_000

function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number)
  return Date.UTC(y!, m! - 1, d!) / DAY_MS
}

function fromDayNumber(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10)
}

/** Days from `from` to `to`, both included. */
export function inclusiveDays(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from) + 1
}

/**
 * The dates a preset stands for, in Manila time. "This month" runs from the
 * 1st to today; "Last month" is the whole previous calendar month; "Last 7
 * days" is today and the six days before. `custom` has no dates of its own.
 */
export function presetRange(preset: Exclude<RangePreset, "custom">, now: Date = new Date()): { from: string; to: string } {
  const today = manilaToday(now)
  const [y, m] = today.split("-").map(Number)
  const firstOfMonth = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`
  switch (preset) {
    case "this-month":
      return { from: firstOfMonth, to: today }
    case "last-month": {
      const lastDay = fromDayNumber(dayNumber(firstOfMonth) - 1)
      return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay }
    }
    case "last-7":
      return { from: fromDayNumber(dayNumber(today) - 6), to: today }
  }
}

export type RangeResult = { ok: true; from: string; to: string } | { ok: false; message: string }

/** Checks a picked period against the server's rules, with a message for each failure. */
export function validateReportRange(from: string, to: string, now: Date = new Date()): RangeResult {
  if (!from || !to) return { ok: false, message: "Pick a start and an end date." }
  if (!isValidDateParam(from) || !isValidDateParam(to)) return { ok: false, message: "Enter real dates." }
  if (to > manilaToday(now)) return { ok: false, message: "The end date can't be in the future." }
  if (from > to) return { ok: false, message: "The start date must be on or before the end date." }
  if (inclusiveDays(from, to) > REPORT_MAX_DAYS) {
    return { ok: false, message: `Pick at most ${REPORT_MAX_DAYS} days.` }
  }
  return { ok: true, from, to }
}

/** `<base>/api/admin/reports/<report>?from=...&to=...&format=...`. `base` has no trailing slash. */
export function reportUrl(report: ReportKey, from: string, to: string, format: ReportFormat, base = ""): string {
  const query = new URLSearchParams({ from, to, format })
  return `${base.replace(/\/+$/, "")}/api/admin/reports/${encodeURIComponent(report)}?${query.toString()}`
}

/** The name the server gave the file, or `fallback` when the header is missing or odd. */
export function filenameFromDisposition(header: string | null | undefined, fallback: string): string {
  if (!header) return fallback
  const match = /filename\s*=\s*"([^"]+)"/i.exec(header) ?? /filename\s*=\s*([^;\s]+)/i.exec(header)
  const raw = match?.[1]?.trim()
  if (!raw) return fallback
  // Never let a server value pick a folder: keep the last path segment only.
  const name = raw.split(/[\\/]/).pop() ?? ""
  return name && name !== "." && name !== ".." ? name : fallback
}

/** A town as the server writes it in a filename: lower case, words joined by "-". */
export function municipalitySlug(municipality: string): string {
  return municipality
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/**
 * `move-apayao-<report>_<from>_to_<to>.<ext>`, the same name the server
 * sends; a municipal admin's (Part 14) also names the town after the report.
 */
export function fallbackFilename(
  report: ReportKey,
  from: string,
  to: string,
  format: ReportFormat,
  municipality?: string | null,
): string {
  const town = municipality ? `_${municipalitySlug(municipality)}` : ""
  return `move-apayao-${report}${town}_${from}_to_${to}.${FORMAT_EXTENSION[format]}`
}

/**
 * The scope line on the Reports page (Part 14). The server decides the
 * scope from the account; this only says it: a municipal admin's reports
 * cover their own municipality, everyone else's the whole province.
 */
export function reportScopeLine(user: { role?: string | null; municipality?: string | null } | null | undefined): string {
  if (user?.role === "municipal_admin") {
    // The server refuses a municipal admin with no town (403); never claim the province for one.
    if (!user.municipality) return "Municipality: not set. Ask the MOVE Apayao office to set your municipality."
    return `Municipality: ${user.municipality}. These reports cover only drivers registered in ${user.municipality}, and their trips, runs, ratings, SOS, feedback and vehicles.`
  }
  return "All municipalities of Apayao (province-wide)."
}

/**
 * The toast text for a failed download. The server's own 400 message is
 * shown as is; a 429 and a 403 get fixed wording (a 403 for wellness
 * statistics says the wellness access was removed); anything else is generic.
 */
export function reportErrorMessage(status: number | null, body: unknown): string {
  const serverMessage =
    body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
      ? ((body as { error: string }).error.trim() || null)
      : null
  if (status === null) return "Could not reach the server. Check your connection and try again."
  if (status === 429) return serverMessage ?? "Too many report downloads. Wait a minute and try again."
  if (status === 403 && serverMessage === "WELLNESS_ACCESS_REQUIRED") return "Your account no longer has wellness access."
  if (status === 403) return "Your account can't download reports."
  if (status === 400) return serverMessage ?? "Those dates can't be used for a report."
  if (status === 401) return "Your session has ended. Sign in again."
  return (status < 500 && serverMessage) || "The report could not be made. Try again in a moment."
}
