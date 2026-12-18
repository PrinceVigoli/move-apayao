import { parseManilaRange, type ManilaRange, type ParsedManilaRange } from "../manila-time";

/**
 * Request parsing for `GET /admin/reports/:report` (Part 9). The range rules
 * are the shared Manila ones (lib/manila-time.ts): Asia/Manila calendar
 * days, inclusive, `to` on or after `from`, at most 366 days, and `to` not
 * after today in Manila. Nothing is clamped or defaulted.
 */

export const REPORT_MAX_DAYS = 366;

export const REPORT_FORMATS = ["xlsx", "pdf"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const REPORT_CONTENT_TYPES: Record<ReportFormat, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};

export function parseReportRange(from: unknown, to: unknown, now: Date = new Date()): ParsedManilaRange {
  return parseManilaRange(from, to, { maxDays: REPORT_MAX_DAYS, now });
}

export function parseReportFormat(value: unknown): ReportFormat | null {
  return typeof value === "string" && (REPORT_FORMATS as readonly string[]).includes(value) ? (value as ReportFormat) : null;
}

/** A town as it appears in a filename: lower case, letters and digits, words joined by "-". */
export function municipalitySlug(municipality: string): string {
  return municipality
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * `move-apayao-<report>_<from>_to_<to>.<ext>` (Part 9). A municipal admin's
 * report (Part 14) names its town:
 * `move-apayao-<report>_<town>_<from>_to_<to>.<ext>`, e.g. `santa-marcela`.
 */
export function reportFilename(
  report: string,
  range: Pick<ManilaRange, "startDate" | "endDate">,
  format: ReportFormat,
  municipality?: string | null,
): string {
  const town = municipality ? `_${municipalitySlug(municipality)}` : "";
  return `move-apayao-${report}${town}_${range.startDate}_to_${range.endDate}.${format}`;
}
