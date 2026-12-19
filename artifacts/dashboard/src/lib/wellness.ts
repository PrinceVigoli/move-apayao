/**
 * Pure helpers for the Driver wellness page, the superadmin switch and the
 * Users page "Wellness access" toggle (Part 13, Task 32).
 *
 * This is health data, so the page only shows neutral numbers: no alerts, no
 * verdict words, no red/amber/green. Times are Manila, never the browser's
 * zone. Nothing here (or on the page) exports or prints wellness data.
 */

/** The fields of a watch summary the dashboard reads (matches `WellnessSummary`). */
export interface SummaryLike {
  windowStart: string
  windowEnd: string
  avgBpm: number
  minBpm: number
  maxBpm: number
  sampleCount: number
  receivedAt?: string
}

export const OFF_MESSAGE = "Driver wellness monitoring is turned off."
export const NO_DRIVERS_MESSAGE = "No consenting drivers are on shift right now."
export const NOT_ON_SHIFT = "Not on shift"

/** Wellness reads are audited on the server: refresh by hand, never faster than this. */
export const MIN_REFRESH_MS = 60_000

/** Whole seconds left before Refresh may be used again (0 = ready). `lastFetchAt` is epoch ms. */
export function refreshCooldownSeconds(lastFetchAt: number | null | undefined, nowMs: number): number {
  if (!lastFetchAt || !Number.isFinite(lastFetchAt)) return 0
  const left = MIN_REFRESH_MS - (nowMs - lastFetchAt)
  if (left <= 0) return 0
  return Math.min(Math.ceil(left / 1000), MIN_REFRESH_MS / 1000)
}

/**
 * Props for the history dialog. It renders through a portal outside the
 * page's `print:hidden` wrapper, so it carries its own print rule and the
 * `data-wellness` marker that index.css hides (with its overlay) when printing.
 */
export const WELLNESS_DIALOG_PROPS = {
  "data-wellness": "",
  className: "max-w-3xl print:hidden",
} as const

/**
 * Query options shared by every wellness read. Health data must never outlive
 * the page: `gcTime: 0` drops it from memory on unmount (the app has no query
 * persister, and `meta.persist = false` keeps it out of one if added), no
 * refetch on focus or reconnect (each read writes an audit row), and no
 * automatic retry.
 */
export const WELLNESS_QUERY_OPTIONS = {
  gcTime: 0,
  staleTime: MIN_REFRESH_MS,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  refetchInterval: false,
  meta: { persist: false },
} as const

// ---- Manila time ---------------------------------------------------------

const MANILA = "Asia/Manila"

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA,
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
})

function parts(date: Date): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of PARTS.formatToParts(date)) out[p.type] = p.value
  return out
}

function parseTime(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}

/** "Dec 17, 3:05 PM" in Manila time, or "—" for a missing or invalid time. */
export function formatManilaDateTime(iso: string | null | undefined): string {
  const d = parseTime(iso)
  if (!d) return "—"
  const p = parts(d)
  return `${p.month} ${p.day}, ${p.hour}:${p.minute} ${String(p.dayPeriod).toUpperCase()}`
}

/** "3:05 PM" in Manila time (chart axis and history table). */
export function formatManilaClock(iso: string | number | null | undefined): string {
  const d = typeof iso === "number" ? new Date(iso) : parseTime(iso)
  if (!d || Number.isNaN(d.getTime())) return "—"
  const p = parts(d)
  return `${p.hour}:${p.minute} ${String(p.dayPeriod).toUpperCase()}`
}

// ---- Number and label formatting -----------------------------------------

/** "45 min", "2 h", "2 h 5 min"; null means unknown. */
export function formatDuration(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return "—"
  const total = Math.round(minutes)
  if (total < 60) return `${total} min`
  const h = Math.floor(total / 60)
  const m = total % 60
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

/** A shift longer than this is flagged with its start (likely left online). */
export const LONG_SHIFT_MINUTES = 16 * 60

const MANILA_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: MANILA, year: "numeric", month: "2-digit", day: "2-digit" })

function manilaDay(d: Date): string {
  return MANILA_DAY.format(d)
}

/**
 * "On shift" column: null `shiftStartedAt` means the driver is not online.
 * With `now`, a shift that began on an earlier Manila day or has run over 16 h
 * is shown as "<duration> (since Dec 16, 10:00 PM)" instead of a bare number.
 */
export function onShiftLabel(
  shiftStartedAt: string | null | undefined,
  onShiftMinutes: number | null | undefined,
  now?: Date | string | null,
): string {
  if (!shiftStartedAt) return NOT_ON_SHIFT
  const base = formatDuration(onShiftMinutes)
  const start = parseTime(shiftStartedAt)
  const at = now == null ? null : now instanceof Date ? now : parseTime(now)
  if (!start || !at || Number.isNaN(at.getTime())) return base
  const long = onShiftMinutes != null && onShiftMinutes > LONG_SHIFT_MINUTES
  if (long || manilaDay(start) !== manilaDay(at)) return `${base} (since ${formatManilaDateTime(shiftStartedAt)})`
  return base
}

/** "Since last break" column; also "Not on shift" while the driver is offline. */
export function sinceBreakLabel(
  shiftStartedAt: string | null | undefined,
  sinceLastBreakMinutes: number | null | undefined,
): string {
  if (!shiftStartedAt) return NOT_ON_SHIFT
  return formatDuration(sinceLastBreakMinutes)
}

/** "<n> min ago"; "Just now" under a minute; "No data yet" when nothing arrived. */
export function minutesAgoLabel(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return "No data yet"
  const m = Math.floor(minutes)
  if (m < 1) return "Just now"
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  const rest = m % 60
  return rest === 0 ? `${h} h ago` : `${h} h ${rest} min ago`
}

/** Grey the "<n> min ago" cell when nothing arrived or it is older than `staleAfter` (15). */
export function isStale(minutes: number | null | undefined, staleAfter: number): boolean {
  if (minutes == null || !Number.isFinite(minutes)) return true
  return minutes > staleAfter
}

function bpm(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/** "82.5" or "—". */
export function formatAvgBpm(summary: Pick<SummaryLike, "avgBpm"> | null | undefined): string {
  return summary && Number.isFinite(summary.avgBpm) ? bpm(summary.avgBpm) : "—"
}

/** "70–101" (en dash) or "—". */
export function formatBpmRange(summary: Pick<SummaryLike, "minBpm" | "maxBpm"> | null | undefined): string {
  if (!summary || !Number.isFinite(summary.minBpm) || !Number.isFinite(summary.maxBpm)) return "—"
  return `${bpm(summary.minBpm)}–${bpm(summary.maxBpm)}`
}

// ---- Chart data and its text alternative ---------------------------------

export interface ChartPoint {
  /** Window end, epoch ms (the x value). */
  t: number
  avg: number
  min: number
  max: number
}

/** Valid summaries as chart points, oldest first (the server already sends oldest first; don't trust it). */
export function toChartPoints(summaries: ReadonlyArray<SummaryLike> | null | undefined): ChartPoint[] {
  const points: ChartPoint[] = []
  for (const s of summaries ?? []) {
    const t = parseTime(s.windowEnd)?.getTime()
    if (t == null || ![s.avgBpm, s.minBpm, s.maxBpm].every(Number.isFinite)) continue
    points.push({ t, avg: s.avgBpm, min: s.minBpm, max: s.maxBpm })
  }
  return points.sort((a, b) => a.t - b.t)
}

/**
 * One sentence for a chart's accessible name: how many summaries, the span,
 * and the lowest and highest values. Neutral wording only.
 */
export function chartSummaryText(summaries: ReadonlyArray<SummaryLike> | null | undefined): string {
  const points = toChartPoints(summaries)
  if (points.length === 0) return "No heart rate summaries."
  const first = points[0]!
  const last = points[points.length - 1]!
  const low = Math.min(...points.map((p) => p.min))
  const high = Math.max(...points.map((p) => p.max))
  const avgs = points.map((p) => p.avg)
  return (
    `Heart rate, ${points.length} summar${points.length === 1 ? "y" : "ies"} ` +
    `from ${formatManilaClock(first.t)} to ${formatManilaClock(last.t)}. ` +
    `Average ${bpm(avgs[0]!)} bpm at first and ${bpm(avgs[avgs.length - 1]!)} bpm at last. ` +
    `Lowest ${bpm(low)} bpm, highest ${bpm(high)} bpm.`
  )
}

export interface HistoryRow {
  key: string
  time: string
  avg: string
  range: string
  samples: string
}

/** The table alternative to the history chart: newest first, Manila times. */
export function historyRows(summaries: ReadonlyArray<SummaryLike> | null | undefined): HistoryRow[] {
  return [...(summaries ?? [])]
    .filter((s) => parseTime(s.windowEnd) != null)
    .sort((a, b) => new Date(b.windowEnd).getTime() - new Date(a.windowEnd).getTime())
    .map((s) => ({
      key: `${s.windowStart}|${s.windowEnd}`,
      time: `${formatManilaClock(s.windowStart)}–${formatManilaClock(s.windowEnd)}`,
      avg: formatAvgBpm(s),
      range: formatBpmRange(s),
      samples: Number.isFinite(s.sampleCount) ? String(s.sampleCount) : "—",
    }))
}

// ---- Page state mapping ----------------------------------------------------

export type WellnessViewState =
  | { kind: "loading" }
  | { kind: "off" }
  | { kind: "forbidden"; message: string }
  | { kind: "not_found"; message: string }
  | { kind: "error"; message: string }
  | { kind: "empty"; message: string }
  | { kind: "ready" }

function statusOf(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === "number" ? status : null
}

function codeOf(error: unknown): string | null {
  const code = (error as { data?: { code?: unknown } | null } | null)?.data?.code
  return typeof code === "string" ? code : null
}

export const FORBIDDEN_MESSAGE =
  "You don't have access to driver wellness. Ask a superadmin to grant it to your account."
export const NOT_FOUND_MESSAGE = "Driver wellness isn't available on this server yet."
export const ERROR_MESSAGE = "Driver wellness could not be loaded. Check the connection and try Refresh."

/** A short message for a failed request, by status and the server's code. */
export function errorMessage(error: unknown): string {
  const status = statusOf(error)
  if (status === 403) return FORBIDDEN_MESSAGE
  if (status === 404) return NOT_FOUND_MESSAGE
  if (status === 401) return "Your session has ended. Sign in again."
  if (status === 429) return "Too many requests. Wait a minute and try Refresh."
  return ERROR_MESSAGE
}

/**
 * The list page's state. `enabled: false` wins over everything: the server
 * returns no data then. A 403 means the grant was revoked (or never given); a
 * 404 an old server.
 */
export function listViewState(input: {
  isLoading: boolean
  error: unknown | null
  data: { enabled: boolean; drivers: ReadonlyArray<unknown> } | null | undefined
}): WellnessViewState {
  if (input.error != null) {
    const status = statusOf(input.error)
    if (status === 403) return { kind: "forbidden", message: FORBIDDEN_MESSAGE }
    if (status === 404) return { kind: "not_found", message: NOT_FOUND_MESSAGE }
    return { kind: "error", message: errorMessage(input.error) }
  }
  if (input.isLoading || !input.data) return { kind: "loading" }
  if (!input.data.enabled) return { kind: "off" }
  if (input.data.drivers.length === 0) return { kind: "empty", message: NO_DRIVERS_MESSAGE }
  return { kind: "ready" }
}

export const HISTORY_EMPTY_MESSAGE = "No summaries in the last 24 hours."
export const HISTORY_NOT_FOUND_MESSAGE =
  "This driver is not sharing wellness data (not an E-jeep driver, or consent was withdrawn)."

/** The 24 h history panel's state; a 404 means the driver is not a consented e-jeep driver. */
export function historyViewState(input: {
  isLoading: boolean
  error: unknown | null
  data: { enabled: boolean; summaries: ReadonlyArray<unknown> } | null | undefined
}): WellnessViewState {
  if (input.error != null) {
    const status = statusOf(input.error)
    if (status === 403) return { kind: "forbidden", message: FORBIDDEN_MESSAGE }
    if (status === 404) return { kind: "not_found", message: HISTORY_NOT_FOUND_MESSAGE }
    return { kind: "error", message: errorMessage(input.error) }
  }
  if (input.isLoading || !input.data) return { kind: "loading" }
  if (!input.data.enabled) return { kind: "off" }
  if (input.data.summaries.length === 0) return { kind: "empty", message: HISTORY_EMPTY_MESSAGE }
  return { kind: "ready" }
}

// ---- Mutations (switch and access toggle) ----------------------------------

/** A mutation failure shown in the confirm dialog (never raw server text). */
export function mutationErrorMessage(error: unknown): string {
  const status = statusOf(error)
  const code = codeOf(error)
  if (status === 403) return "Only a superadmin can change this."
  if (status === 401) return "Your session has ended. Sign in again."
  if (status === 404) return "That account no longer exists."
  if (status === 409 && code === "WELLNESS_ACCESS_ADMINS_ONLY") {
    return "Wellness access applies to admin accounts only."
  }
  if (status === 429) return "Too many requests. Wait a minute and try again."
  return "The change could not be saved. Nothing was changed. Try again."
}

export interface ConfirmCopy {
  title: string
  description: string
  confirm: string
}

/** Confirm step for the global switch. Describes what turning it on or off does. */
export function switchConfirmCopy(next: boolean): ConfirmCopy {
  return next
    ? {
        title: "Turn on driver wellness monitoring?",
        description:
          "E-jeep drivers who opted in will start sharing heart rate summaries from their Garmin watches. " +
          "Superadmins and admins with wellness access will be able to see them, and each view is written to the audit log.",
        confirm: "Turn on",
      }
    : {
        title: "Turn off driver wellness monitoring?",
        description:
          "New summaries will be rejected and nothing is shown to admins or drivers. " +
          "Driver consents and watch links are kept, and the 30-day deletion keeps running.",
        confirm: "Turn off",
      }
}

/** Confirm step for granting or removing one admin's wellness access. */
export function accessConfirmCopy(next: boolean, name: string): ConfirmCopy {
  const who = name.trim() || "this admin"
  return next
    ? {
        title: `Give ${who} wellness access?`,
        description:
          "They will be able to open Driver wellness and see drivers' heart rate summaries. " +
          "Every view is written to the audit log. If their dashboard is already open, Driver wellness " +
          "appears the next time they switch back to it (checked at most once a minute) or reload it.",
        confirm: "Give access",
      }
    : {
        title: `Remove wellness access for ${who}?`,
        description: "They will no longer see Driver wellness. This takes effect on their next request.",
        confirm: "Remove access",
      }
}
