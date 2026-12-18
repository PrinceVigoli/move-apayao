/**
 * Pure helpers for the trip history export (Part 19, Task 50): the period
 * choices in Manila days, range checks, the download URL, the saved filename
 * and the wording of a failed download. No React Native imports, so it is
 * unit tested with node:test. The server re-checks every rule; this only
 * spares the driver a round trip and one of their 10 downloads per hour.
 */
import { addDays, daysInclusive, isIsoDate, manilaToday } from "@/lib/earnings-view";

export const EXPORT_MAX_DAYS = 366;

export type ExportFormat = "pdf" | "xlsx";
export type ExportPeriod = "this-month" | "last-month" | "this-year" | "custom";

export const EXPORT_PERIODS: readonly { key: ExportPeriod; label: string }[] = [
  { key: "this-month", label: "This month" },
  { key: "last-month", label: "Last month" },
  { key: "this-year", label: "This year" },
  { key: "custom", label: "Custom" },
];

export const EXPORT_FORMATS: readonly { key: ExportFormat; label: string }[] = [
  { key: "pdf", label: "PDF" },
  { key: "xlsx", label: "Excel" },
];

export const EXPORT_OFFLINE_MESSAGE =
  "You're offline. Connect to download your trip history.";
export const EXPORT_RATE_LIMIT_MESSAGE = "Too many downloads. Try again later.";
export const EXPORT_SHARE_UNAVAILABLE_MESSAGE =
  "This phone can't open the share sheet, so the file could not be opened.";

/**
 * The dates a preset stands for, in Manila time. "This month" runs from the
 * 1st to today, "Last month" is the whole previous calendar month, "This
 * year" runs from 1 January to today. Null for "custom" (it has no dates of
 * its own) or when `today` is not a real date.
 */
export function exportPresetRange(
  period: Exclude<ExportPeriod, "custom">,
  today: string = manilaToday(),
): { from: string; to: string } {
  const year = today.slice(0, 4);
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  switch (period) {
    case "this-month":
      return { from: firstOfMonth, to: today };
    case "last-month": {
      const lastDay = addDays(firstOfMonth, -1);
      return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay };
    }
    case "this-year":
      return { from: `${year}-01-01`, to: today };
  }
}

export type ExportRangeResult =
  | { ok: true; from: string; to: string }
  | { ok: false; message: string };

/** Checks a period against the server's rules, with a message for each failure. */
export function validateExportRange(
  from: string | null | undefined,
  to: string | null | undefined,
  today: string = manilaToday(),
): ExportRangeResult {
  if (!from || !to) return { ok: false, message: "Pick a start and an end day." };
  if (!isIsoDate(from) || !isIsoDate(to)) return { ok: false, message: "Pick real days." };
  if (from > today) return { ok: false, message: "The start day can't be in the future." };
  if (from > to) return { ok: false, message: "The start day must be on or before the end day." };
  // The server clamps an end day after today; say it here so nothing is a surprise.
  const end = to > today ? today : to;
  if (daysInclusive(from, end) > EXPORT_MAX_DAYS) {
    return { ok: false, message: `Pick at most ${EXPORT_MAX_DAYS} days.` };
  }
  return { ok: true, from, to: end };
}

/** The export's range for a choice; `custom` uses the days the driver picked. */
export function exportRangeFor(
  period: ExportPeriod,
  custom: { from: string; to: string } | null,
  today: string = manilaToday(),
): ExportRangeResult {
  const dates = period === "custom" ? custom : exportPresetRange(period, today);
  return validateExportRange(dates?.from, dates?.to, today);
}

/** `<base>/api/drivers/me/trips/export?from=...&to=...&format=...`. `base` may end in "/". */
export function exportUrl(base: string, from: string, to: string, format: ExportFormat): string {
  const query = new URLSearchParams({ from, to, format });
  return `${base.replace(/\/+$/, "")}/api/drivers/me/trips/export?${query.toString()}`;
}

/** `Mmm D, YYYY` for a Manila day string, for the sheet's summary line. */
export function formatExportDay(day: string): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const [y, m, d] = day.split("-").map(Number);
  return `${months[(m ?? 1) - 1]} ${d}, ${y}`;
}

export function exportPeriodSummary(from: string, to: string): string {
  return from === to ? formatExportDay(from) : `${formatExportDay(from)} – ${formatExportDay(to)}`;
}

/** `move-trips-<yyyymmdd>-<yyyymmdd>.<ext>`, the name the server sends. */
export function fallbackExportFilename(from: string, to: string, format: ExportFormat): string {
  return `move-trips-${from.replace(/-/g, "")}-${to.replace(/-/g, "")}.${format}`;
}

/**
 * The file name from a Content-Disposition header, or `fallback` when it is
 * missing or odd. Only letters, digits, dot, dash and underscore survive, so
 * a server value can never pick a folder or break the cache path.
 */
export function exportFilenameFromDisposition(
  header: string | null | undefined,
  fallback: string,
): string {
  if (!header) return fallback;
  const match = /filename\s*=\s*"([^"]+)"/i.exec(header) ?? /filename\s*=\s*([^;\s]+)/i.exec(header);
  const raw = match?.[1]?.trim();
  if (!raw) return fallback;
  const last = raw.split(/[\\/]/).pop() ?? "";
  const safe = last.replace(/[^A-Za-z0-9._-]/g, "_");
  return safe && !/^\.+$/.test(safe) ? safe : fallback;
}

/** Looks a response header up whatever its capitalisation. */
export function headerValue(headers: Record<string, string> | null | undefined, name: string): string | null {
  if (!headers) return null;
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === wanted) return headers[key] ?? null;
  }
  return null;
}

export function mimeTypeFor(format: ExportFormat): string {
  return format === "pdf"
    ? "application/pdf"
    : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
}

/**
 * The text to show for a failed download. Offline (no connection or the
 * request never reached the server) and 429 get the fixed wording from the
 * brief; a 400's own message is shown as is; anything else is generic.
 */
export function exportErrorMessage(failure: {
  offline?: boolean;
  status?: number | null;
  body?: unknown;
}): string {
  if (failure.offline) return EXPORT_OFFLINE_MESSAGE;
  const status = failure.status ?? null;
  const body = failure.body;
  const serverMessage =
    body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
      ? (body as { error: string }).error.trim() || null
      : null;
  if (status === 429) return EXPORT_RATE_LIMIT_MESSAGE;
  if (status === 400) return serverMessage ?? "Those days can't be used. Pick another period.";
  if (status === 401) return "Your session has ended. Sign in again.";
  if (status === 403) return "Your account can't download trip history.";
  if (status === null) return "Could not download your trip history. Try again.";
  return `Your trip history could not be created (error ${status}). Try again.`;
}

/** Parses a downloaded error body, which the file system wrote to disk as text. */
export function parseErrorBody(text: string | null | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
