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
  WELLNESS_QUERY_OPTIONS,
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
