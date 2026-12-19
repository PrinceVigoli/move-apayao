import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  ERROR_MESSAGE,
  FORBIDDEN_MESSAGE,
  HISTORY_EMPTY_MESSAGE,
  HISTORY_NOT_FOUND_MESSAGE,
  MIN_REFRESH_MS,
  NOT_FOUND_MESSAGE,
  NOT_ON_SHIFT,
  NO_DRIVERS_MESSAGE,
  OFF_MESSAGE,
  WELLNESS_DIALOG_PROPS,
  WELLNESS_QUERY_OPTIONS,
  refreshCooldownSeconds,
  accessConfirmCopy,
  chartSummaryText,
  errorMessage,
  formatAvgBpm,
  formatBpmRange,
  formatDuration,
  formatManilaClock,
  formatManilaDateTime,
  historyRows,
  historyViewState,
  isStale,
  listViewState,
  minutesAgoLabel,
  mutationErrorMessage,
  onShiftLabel,
  sinceBreakLabel,
  switchConfirmCopy,
  toChartPoints,
} from "./wellness"

const s = (end: string, avg: number, min = avg - 5, max = avg + 5, start?: string) => ({
  windowStart: start ?? new Date(new Date(end).getTime() - 300_000).toISOString(),
  windowEnd: end,
  avgBpm: avg,
  minBpm: min,
  maxBpm: max,
  sampleCount: 60,
})

test("Manila time: UTC 07:05 is 3:05 PM the same day; late UTC rolls to the next Manila day", () => {
  assert.equal(formatManilaDateTime("2026-12-17T07:05:00Z"), "Dec 17, 3:05 PM")
  assert.equal(formatManilaDateTime("2026-12-17T16:30:00Z"), "Dec 18, 12:30 AM")
  assert.equal(formatManilaClock("2026-12-17T04:00:00Z"), "12:00 PM")
  assert.equal(formatManilaClock(Date.parse("2026-12-17T00:00:00Z")), "8:00 AM")
  assert.equal(formatManilaDateTime(null), "—")
  assert.equal(formatManilaDateTime("not a date"), "—")
  assert.equal(formatManilaClock(undefined), "—")
})

test("durations", () => {
  assert.equal(formatDuration(0), "0 min")
  assert.equal(formatDuration(45), "45 min")
  assert.equal(formatDuration(60), "1 h")
  assert.equal(formatDuration(125), "2 h 5 min")
  assert.equal(formatDuration(59.6), "1 h", "rounds before splitting into hours")
  assert.equal(formatDuration(null), "—")
  assert.equal(formatDuration(-1), "—")
  assert.equal(formatDuration(Number.NaN), "—")
})

test("a null shift start is shown as Not on shift, never as 0 min", () => {
  assert.equal(NOT_ON_SHIFT, "Not on shift")
  assert.equal(onShiftLabel(null, null), "Not on shift")
  assert.equal(onShiftLabel(null, 30), "Not on shift")
  assert.equal(onShiftLabel(undefined, 30), "Not on shift")
  assert.equal(sinceBreakLabel(null, 10), "Not on shift")
  assert.equal(onShiftLabel("2026-12-17T01:00:00Z", 120), "2 h")
  assert.equal(sinceBreakLabel("2026-12-17T01:00:00Z", 45), "45 min")
  assert.equal(sinceBreakLabel("2026-12-17T01:00:00Z", 0), "0 min")
  assert.equal(sinceBreakLabel("2026-12-17T01:00:00Z", null), "—")
})

test("minutes ago and the grey rule (null or over the server's threshold)", () => {
  assert.equal(minutesAgoLabel(null), "No data yet")
  assert.equal(minutesAgoLabel(0), "Just now")
  assert.equal(minutesAgoLabel(0.4), "Just now")
  assert.equal(minutesAgoLabel(3), "3 min ago")
  assert.equal(minutesAgoLabel(75), "1 h 15 min ago")
  assert.equal(minutesAgoLabel(120), "2 h ago")
  assert.equal(isStale(null, 15), true)
  assert.equal(isStale(15, 15), false, "exactly 15 is not over 15")
  assert.equal(isStale(16, 15), true)
  assert.equal(isStale(0, 15), false)
})

test("bpm formatting: whole numbers plain, fractions to one place, en dash range", () => {
  assert.equal(formatAvgBpm({ avgBpm: 82.46 }), "82.5")
  assert.equal(formatAvgBpm({ avgBpm: 80 }), "80")
  assert.equal(formatAvgBpm(null), "—")
  assert.equal(formatBpmRange({ minBpm: 70, maxBpm: 101 }), "70–101")
  assert.equal(formatBpmRange(null), "—")
  assert.equal(formatBpmRange({ minBpm: Number.NaN, maxBpm: 3 }), "—")
})

test("chart points are sorted oldest first and drop invalid rows", () => {
  const points = toChartPoints([
    s("2026-12-17T02:10:00Z", 90),
    s("2026-12-17T02:00:00Z", 80),
    { ...s("bad", 70, 65, 75, "2026-12-17T02:00:00Z") },
    { ...s("2026-12-17T02:05:00Z", Number.NaN) },
  ])
  assert.deepEqual(
    points.map((p) => p.avg),
    [80, 90],
  )
  assert.deepEqual(toChartPoints(null), [])
})

test("chart text alternative states the span, count, first and last average and the extremes", () => {
  const text = chartSummaryText([
    s("2026-12-17T02:00:00Z", 80, 70, 95),
    s("2026-12-17T02:05:00Z", 90, 75, 110),
  ])
  assert.match(text, /2 summaries/)
  assert.match(text, /from 10:00 AM to 10:05 AM/)
  assert.match(text, /Average 80 bpm at first and 90 bpm at last/)
  assert.match(text, /Lowest 70 bpm, highest 110 bpm/)
  assert.match(chartSummaryText([s("2026-12-17T02:00:00Z", 80)]), /1 summary/)
  assert.equal(chartSummaryText([]), "No heart rate summaries.")
  // Neutral wording: no verdicts or alerts.
  assert.doesNotMatch(text, /alert|warning|danger|abnormal|unsafe|high risk|fatigue|drowsy/i)
})

test("history table rows are newest first with Manila times", () => {
  const rows = historyRows([s("2026-12-17T02:00:00Z", 80, 70, 95), s("2026-12-17T02:05:00Z", 90, 75, 110)])
  assert.equal(rows.length, 2)
  assert.equal(rows[0]!.time, "10:00 AM–10:05 AM")
  assert.equal(rows[0]!.avg, "90")
  assert.equal(rows[0]!.range, "75–110")
  assert.equal(rows[0]!.samples, "60")
  assert.equal(rows[1]!.time, "9:55 AM–10:00 AM")
  assert.deepEqual(historyRows(undefined), [])
})

const listOk = (enabled: boolean, drivers: unknown[]) => ({ enabled, drivers })

test("list state mapping: loading, off, empty, ready, 403, 404, error", () => {
  assert.deepEqual(listViewState({ isLoading: true, error: null, data: undefined }), { kind: "loading" })
  assert.deepEqual(listViewState({ isLoading: false, error: null, data: undefined }), { kind: "loading" })
  assert.deepEqual(listViewState({ isLoading: false, error: null, data: listOk(false, []) }), { kind: "off" })
  // Off wins even if the server (wrongly) sent drivers.
  assert.deepEqual(listViewState({ isLoading: false, error: null, data: listOk(false, [{}]) }), { kind: "off" })
  assert.deepEqual(listViewState({ isLoading: false, error: null, data: listOk(true, []) }), {
    kind: "empty",
    message: NO_DRIVERS_MESSAGE,
  })
  assert.deepEqual(listViewState({ isLoading: false, error: null, data: listOk(true, [{}]) }), { kind: "ready" })
  assert.deepEqual(listViewState({ isLoading: false, error: { status: 403 }, data: undefined }), {
    kind: "forbidden",
    message: FORBIDDEN_MESSAGE,
  })
  assert.deepEqual(listViewState({ isLoading: false, error: { status: 404 }, data: undefined }), {
    kind: "not_found",
    message: NOT_FOUND_MESSAGE,
  })
  assert.deepEqual(listViewState({ isLoading: false, error: { status: 500 }, data: undefined }), {
    kind: "error",
    message: ERROR_MESSAGE,
  })
  assert.deepEqual(listViewState({ isLoading: false, error: new TypeError("Failed to fetch"), data: undefined }), {
    kind: "error",
    message: ERROR_MESSAGE,
  })
  // An error beats stale data from a failed refetch (revoked access must hide the table).
  assert.equal(listViewState({ isLoading: false, error: { status: 403 }, data: listOk(true, [{}]) }).kind, "forbidden")
  assert.equal(OFF_MESSAGE, "Driver wellness monitoring is turned off.")
})

test("history state mapping: 404 means not a consented e-jeep driver", () => {
  const ok = (enabled: boolean, summaries: unknown[]) => ({ enabled, summaries })
  assert.deepEqual(historyViewState({ isLoading: true, error: null, data: undefined }), { kind: "loading" })
  assert.deepEqual(historyViewState({ isLoading: false, error: { status: 404 }, data: undefined }), {
    kind: "not_found",
    message: HISTORY_NOT_FOUND_MESSAGE,
  })
  assert.equal(historyViewState({ isLoading: false, error: { status: 403 }, data: undefined }).kind, "forbidden")
  assert.equal(historyViewState({ isLoading: false, error: { status: 502 }, data: undefined }).kind, "error")
  assert.deepEqual(historyViewState({ isLoading: false, error: null, data: ok(false, []) }), { kind: "off" })
  assert.deepEqual(historyViewState({ isLoading: false, error: null, data: ok(true, []) }), {
    kind: "empty",
    message: HISTORY_EMPTY_MESSAGE,
  })
  assert.deepEqual(historyViewState({ isLoading: false, error: null, data: ok(true, [{}]) }), { kind: "ready" })
})

test("error messages never echo server text", () => {
  assert.equal(errorMessage({ status: 401 }), "Your session has ended. Sign in again.")
  assert.equal(errorMessage({ status: 429 }).startsWith("Too many requests"), true)
  assert.equal(errorMessage({ status: 500, data: { error: "SELECT secret FROM users" } }), ERROR_MESSAGE)
  assert.equal(mutationErrorMessage({ status: 403 }), "Only a superadmin can change this.")
  assert.equal(
    mutationErrorMessage({ status: 409, data: { code: "WELLNESS_ACCESS_ADMINS_ONLY" } }),
    "Wellness access applies to admin accounts only.",
  )
  assert.equal(mutationErrorMessage({ status: 404 }), "That account no longer exists.")
  assert.match(mutationErrorMessage({ status: 500, data: { error: "boom" } }), /Nothing was changed/)
})

test("wellness queries are never persisted, refetched on focus, polled or retried", () => {
  assert.equal(WELLNESS_QUERY_OPTIONS.gcTime, 0)
  assert.equal(WELLNESS_QUERY_OPTIONS.refetchInterval, false)
  assert.equal(WELLNESS_QUERY_OPTIONS.refetchOnWindowFocus, false)
  assert.equal(WELLNESS_QUERY_OPTIONS.refetchOnReconnect, false)
  assert.equal(WELLNESS_QUERY_OPTIONS.retry, false)
  assert.equal(WELLNESS_QUERY_OPTIONS.meta.persist, false)
  assert.ok(WELLNESS_QUERY_OPTIONS.staleTime >= 60_000)
  assert.equal(MIN_REFRESH_MS, 60_000)
})

test("confirm copy says what the switch and the grant do", () => {
  const on = switchConfirmCopy(true)
  const off = switchConfirmCopy(false)
  assert.match(on.title, /Turn on/)
  assert.match(on.description, /audit log/)
  assert.match(off.description, /consents and watch links are kept/i)
  assert.match(off.description, /30-day deletion keeps running/)
  assert.equal(accessConfirmCopy(true, "Ana Cruz").title, "Give Ana Cruz wellness access?")
  assert.equal(accessConfirmCopy(false, "Ana Cruz").confirm, "Remove access")
  assert.equal(accessConfirmCopy(true, "  ").title, "Give this admin wellness access?")
  // An open tab picks up a grant on its next profile re-check (lib/profile-recheck.ts), not at once.
  assert.match(accessConfirmCopy(true, "Ana Cruz").description, /next time they switch back to it .* or reload it\./)
})

// ---- Source checks: the page stays view-only and unexported ----------------

const here = new URL(".", import.meta.url)
const pageSource = readFileSync(new URL("../pages/wellness.tsx", here), "utf8")

test("wellness page has no export, download, print or storage path", () => {
  assert.doesNotMatch(pageSource, /\.csv|text\/csv|Blob\(|createObjectURL|download=|window\.print|localStorage|sessionStorage|indexedDB/i)
  // Hidden from print so a browser print never carries the data.
  assert.match(pageSource, /print:hidden/)
})

test("wellness page uses only neutral colours: no red, amber or green classes or verdict words", () => {
  assert.doesNotMatch(pageSource, /(text|bg|border|fill|stroke)-(red|amber|orange|yellow|green|emerald|rose)-/)
  assert.doesNotMatch(pageSource, /destructive/)
  assert.doesNotMatch(pageSource, /#(?:f00|ff0000|dc2626|ef4444|22c55e|16a34a)/i)
  // (`role="alert"` and the `ui/alert-dialog` import are not wording shown to staff.)
  assert.doesNotMatch(pageSource, /(?<!role="|ui\/)\b(alert|warning|danger|abnormal|unsafe|fatigue|drowsy|risk)\b/i)
})

test("every wellness query on the page uses the shared never-persist options", () => {
  assert.match(pageSource, /WELLNESS_QUERY_OPTIONS/)
  assert.doesNotMatch(pageSource, /refetchInterval:\s*[1-9]/)
})

test("the history dialog (a portal outside the page wrapper) is print-hidden itself", () => {
  // The dialog is built from exactly these props, and its content is what reaches the print.
  assert.match(pageSource, /<DialogContent \{\.\.\.WELLNESS_DIALOG_PROPS\}>/)
  assert.equal(WELLNESS_DIALOG_PROPS["data-wellness"], "")
  assert.match(WELLNESS_DIALOG_PROPS.className, /(^|\s)print:hidden(\s|$)/)
  // The overlay and portal container are hidden by the global print rule keyed on the marker.
  const css = readFileSync(new URL("../index.css", here), "utf8")
  const rule = /@media print\s*{([^}]*)}/.exec(css)?.[1] ?? ""
  assert.match(rule, /\[data-wellness\]/)
  assert.match(rule, /body > \*:has\(\[data-wellness\]\)/)
  assert.match(rule, /display:\s*none\s*!important/)
})

test("manual refresh is throttled to once a minute with a visible countdown", () => {
  const t0 = 1_000_000
  assert.equal(refreshCooldownSeconds(null, t0), 0)
  assert.equal(refreshCooldownSeconds(0, t0), 0)
  assert.equal(refreshCooldownSeconds(t0, t0), 60)
  assert.equal(refreshCooldownSeconds(t0, t0 + 1), 60)
  assert.equal(refreshCooldownSeconds(t0, t0 + 30_000), 30)
  assert.equal(refreshCooldownSeconds(t0, t0 + 59_001), 1)
  assert.equal(refreshCooldownSeconds(t0, t0 + 60_000), 0)
  assert.equal(refreshCooldownSeconds(t0, t0 - 5_000), 60, "a clock set back never exceeds 60")
  assert.match(pageSource, /refreshCooldownSeconds/)
  assert.match(pageSource, /disabled=\{list\.isFetching \|\| cooldown > 0\}/)
})

test("a failed read hides the earlier data and the Updated line", () => {
  assert.match(pageSource, /const data = list\.error \? undefined : list\.data/)
  assert.doesNotMatch(pageSource, /list\.data\./)
})

test("a long or overnight shift shows its start instead of a bare duration", () => {
  const now = "2026-12-17T07:00:00Z" // 3:00 PM Manila, Dec 17
  assert.equal(onShiftLabel("2026-12-17T01:00:00Z", 360, now), "6 h", "same Manila day, under 16 h")
  assert.equal(
    onShiftLabel("2026-12-16T14:00:00Z", 1020, now),
    "17 h (since Dec 16, 10:00 PM)",
    "started the previous Manila day and over 16 h",
  )
  assert.equal(
    onShiftLabel("2026-12-16T16:30:00Z", 390, now),
    "6 h 30 min",
    "starts at 12:30 AM Manila: same Manila day as now, so not flagged",
  )
  assert.equal(
    onShiftLabel("2026-12-16T15:30:00Z", 450, now),
    "7 h 30 min (since Dec 16, 11:30 PM)",
    "spans Manila midnight",
  )
  assert.equal(onShiftLabel("2026-12-17T01:00:00Z", 1000, now), "16 h 40 min (since Dec 17, 9:00 AM)", "over 16 h")
  assert.equal(onShiftLabel("2026-12-16T16:00:00Z", 960, now), "16 h", "exactly 16 h, same Manila day")
  assert.equal(onShiftLabel(null, 500, now), "Not on shift")
  assert.equal(onShiftLabel("2026-12-16T15:30:00Z", 450), "7 h 30 min", "no clock given, no flag")
})
