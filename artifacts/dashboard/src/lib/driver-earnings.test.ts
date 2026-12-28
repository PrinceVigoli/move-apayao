import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import {
  AUDITED_READ_QUERY_OPTIONS,
  breakdownLines,
  buildPeriodParams,
  earliestCustomFrom,
  earningsViewFor,
  formatKm,
  formatMinutes,
  formatPeriodRange,
  formatPeso,
  inclusiveDays,
  onlineHoursLabel,
  quotedDistanceNote,
  tripKey,
  unmeasuredNote,
} from "./driver-earnings"

// Final review D-I2: an audited read must not be re-run by focus, reconnect
// or a remount, and a period change must not fetch once with the old offset.
test("audited reads never refetch on focus, reconnect or remount", () => {
  assert.equal(AUDITED_READ_QUERY_OPTIONS.refetchOnWindowFocus, false)
  assert.equal(AUDITED_READ_QUERY_OPTIONS.refetchOnReconnect, false)
  assert.equal(AUDITED_READ_QUERY_OPTIONS.refetchOnMount, false)
  assert.ok(AUDITED_READ_QUERY_OPTIONS.staleTime >= 60_000)
  assert.ok(AUDITED_READ_QUERY_OPTIONS.gcTime >= AUDITED_READ_QUERY_OPTIONS.staleTime)
})

test("wiring: the earnings, work-summary and driver-detail queries use the audited options", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8")
  const tab = read("../components/driver-earnings-tab.tsx")
  assert.equal(tab.match(/\.\.\.AUDITED_READ_QUERY_OPTIONS/g)?.length, 2)
  assert.doesNotMatch(tab, /useEffect\(\(\) => setOffset\(0\)/)
  for (const setter of ["setPeriod", "setFrom", "setTo"]) {
    assert.match(tab, new RegExp(`${setter}\\(next\\)\\s*setOffset\\(0\\)`), setter)
  }
  assert.match(read("../pages/driver-detail.tsx"), /getGetAdminDriverQueryKey\(id\), enabled: id !== "", \.\.\.AUDITED_READ_QUERY_OPTIONS/)
})

// 2026-12-15 01:00 in Manila (still 2026-12-14 in UTC).
const NOW = new Date("2026-12-14T17:00:00Z")

test("presets send only the period", () => {
  for (const period of ["today", "week", "month"] as const) {
    assert.deepEqual(buildPeriodParams({ period }, NOW), { ok: true, params: { period } })
  }
})

test("a custom range sends from and to", () => {
  assert.deepEqual(buildPeriodParams({ period: "custom", from: "2026-12-01", to: "2026-12-10" }, NOW), {
    ok: true,
    params: { period: "custom", from: "2026-12-01", to: "2026-12-10" },
  })
})

test("custom `to` is clamped to today in Manila, not UTC", () => {
  const r = buildPeriodParams({ period: "custom", from: "2026-12-10", to: "2026-12-31" }, NOW)
  assert.deepEqual(r, { ok: true, params: { period: "custom", from: "2026-12-10", to: "2026-12-15" } })
})

test("custom needs both dates, real dates, from <= to, and not a future start", () => {
  assert.equal(buildPeriodParams({ period: "custom" }, NOW).ok, false)
  assert.equal(buildPeriodParams({ period: "custom", from: "2026-12-01" }, NOW).ok, false)
  assert.equal(buildPeriodParams({ period: "custom", from: "2026-02-31", to: "2026-12-10" }, NOW).ok, false)
  assert.equal(buildPeriodParams({ period: "custom", from: "2026-12-10", to: "2026-12-01" }, NOW).ok, false)
  assert.equal(buildPeriodParams({ period: "custom", from: "2026-12-16", to: "2026-12-20" }, NOW).ok, false)
})

test("92 days is allowed, 93 is refused (inclusive)", () => {
  // 2026-12-15 back 91 days = 2026-09-15 (92 days inclusive).
  assert.equal(earliestCustomFrom("2026-12-15"), "2026-09-15")
  assert.equal(inclusiveDays("2026-09-15", "2026-12-15"), 92)
  assert.equal(buildPeriodParams({ period: "custom", from: "2026-09-15", to: "2026-12-15" }, NOW).ok, true)
  const over = buildPeriodParams({ period: "custom", from: "2026-09-14", to: "2026-12-15" }, NOW)
  assert.equal(over.ok, false)
  assert.match((over as { message: string }).message, /92/)
})

test("the 92-day cap is measured after clamping `to` to today", () => {
  // to=2027-01-31 clamps to 2026-12-15; from 2026-09-15 is then exactly 92 days.
  const r = buildPeriodParams({ period: "custom", from: "2026-09-15", to: "2027-01-31" }, NOW)
  assert.deepEqual(r, { ok: true, params: { period: "custom", from: "2026-09-15", to: "2026-12-15" } })
})

test("the cap works across a leap day", () => {
  assert.equal(inclusiveDays("2028-02-28", "2028-03-01"), 3)
  assert.equal(earliestCustomFrom("2028-03-31"), "2027-12-31")
})

test("breakdown: Rounding hidden at 0, Other shown only when not 0", () => {
  const base = { base: 20, distance: 36.5, extraPassengers: 10, minimumTopUp: 0, rounding: 0, unexplained: 0 }
  assert.deepEqual(
    breakdownLines(base).map((l) => l.key),
    ["base", "distance", "extraPassengers"],
  )
  assert.deepEqual(
    breakdownLines({ ...base, rounding: -0.24 }).map((l) => l.key),
    ["base", "distance", "extraPassengers", "rounding"],
  )
  // Minimum fare top-up shows at one centavo.
  assert.deepEqual(
    breakdownLines({ ...base, minimumTopUp: 0.01 }).map((l) => l.key),
    ["base", "distance", "extraPassengers", "minimumTopUp"],
  )
  const other = breakdownLines({ ...base, unexplained: -2.5 })
  assert.equal(other.at(-1)!.key, "unexplained")
  assert.equal(other.at(-1)!.label, "Other")
  assert.equal(other.at(-1)!.amount, -2.5)
  // A float-noise zero is still zero.
  assert.equal(breakdownLines({ ...base, rounding: 0.001, unexplained: -0.004 }).length, 3)
  // A one-centavo difference is shown.
  assert.equal(breakdownLines({ ...base, unexplained: 0.01 }).length, 4)
})

test("breakdown: the driver's road to the pickup is a part of the distance pesos", () => {
  const base = { base: 40, distance: 28, extraPassengers: 0, minimumTopUp: 0, rounding: 0, unexplained: 0 }
  assert.deepEqual(breakdownLines({ ...base, pickupDistance: 11.2 }), [
    { key: "base", label: "Base fare", amount: 40 },
    { key: "pickupDistance", label: "Driver to pickup", amount: 11.2 },
    { key: "distance", label: "Trip distance", amount: 16.8 },
  ])
  // Old server (no field) and a trip without a pickup leg (0): one "Distance" line, as before.
  for (const b of [base, { ...base, pickupDistance: 0 }]) {
    assert.deepEqual(breakdownLines(b).map((l) => [l.label, l.amount]), [["Base fare", 40], ["Distance", 28]])
  }
  // The lines still add up, without float noise.
  const lines = breakdownLines({ ...base, distance: 0.3, pickupDistance: 0.1 })
  assert.deepEqual(lines.map((l) => l.amount), [40, 0.1, 0.2])
})

test("the distances under a trip's breakdown", () => {
  assert.equal(quotedDistanceNote({ routeKm: 2, pickupKm: 1.42 }), "Fare quoted on: driver to pickup 1.4 km, trip 2.0 km")
  for (const pickupKm of [null, undefined]) {
    assert.equal(quotedDistanceNote({ routeKm: 2, pickupKm }), "Route distance the fare was quoted on: 2.0 km")
  }
  assert.equal(quotedDistanceNote({ routeKm: null, pickupKm: null }), null)
})

test("wiring: the tab shows that note", () => {
  const tab = readFileSync(new URL("../components/driver-earnings-tab.tsx", import.meta.url), "utf8")
  assert.match(tab, /quotedDistanceNote\(trip\)/)
})

test("trip key combines source and id", () => {
  assert.equal(tripKey({ source: "app", id: 7 }), "app:7")
  assert.equal(tripKey({ source: "walk_up", id: 7 }), "walk_up:7")
  assert.notEqual(tripKey({ source: "app", id: 7 }), tripKey({ source: "walk_up", id: 7 }))
})

test("money is pesos with 2 decimals", () => {
  assert.equal(formatPeso(0), "₱0.00")
  assert.equal(formatPeso(246.5), "₱246.50")
  assert.equal(formatPeso(1234567.891), "₱1,234,567.89")
  assert.equal(formatPeso(-0.24), "-₱0.24")
  assert.equal(formatPeso(-0.001), "₱0.00")
  assert.equal(formatPeso(Number.NaN), "₱0.00")
})

test("a period is written with its first and last day, a single day once", () => {
  assert.equal(formatPeriodRange({ from: "2026-12-15", to: "2026-12-21" }), "15 Dec 2026 – 21 Dec 2026")
  assert.equal(formatPeriodRange({ from: "2026-12-28", to: "2026-12-28" }), "28 Dec 2026")
})

test("km, minutes and online hours", () => {
  assert.equal(formatKm(5.34), "5.3 km")
  assert.equal(formatMinutes(0), "0 min")
  assert.equal(formatMinutes(45), "45 min")
  assert.equal(formatMinutes(120), "2 h")
  assert.equal(formatMinutes(150), "2 h 30 min")
  assert.equal(onlineHoursLabel(null), null)
  assert.equal(onlineHoursLabel(undefined), null)
  assert.equal(onlineHoursLabel(90), "1 h 30 min")
  assert.equal(onlineHoursLabel(0), "0 min")
})

test("view follows the service class; unmeasured caveat", () => {
  assert.equal(earningsViewFor("ejeep"), "work")
  assert.equal(earningsViewFor("ctrike"), "earnings")
  assert.equal(earningsViewFor("etrike"), "earnings")
  assert.equal(unmeasuredNote(0, "trip"), null)
  assert.match(unmeasuredNote(1, "trip")!, /1 trip was not measured/)
  assert.match(unmeasuredNote(3, "run")!, /3 runs were not measured/)
})
