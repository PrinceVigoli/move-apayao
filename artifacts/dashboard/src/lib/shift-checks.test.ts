import assert from "node:assert/strict"
import test from "node:test"
import {
  countShiftStatuses,
  failedItemLabels,
  filterShiftDrivers,
  formatCheckTime,
  isFutureDate,
  isValidDateParam,
  manilaToday,
  shiftDateParam,
  sortShiftDrivers,
  statusLabel,
} from "./shift-checks"

test("status labels are neutral and cover the four server statuses", () => {
  assert.equal(statusLabel("passed"), "Passed")
  assert.equal(statusLabel("failed"), "Failed")
  assert.equal(statusLabel("failed_then_passed"), "Failed then passed")
  assert.equal(statusLabel("not_done"), "Not done")
  assert.equal(statusLabel("something_new"), "something_new")
})

test("manilaToday uses the Manila calendar, not UTC or the browser zone", () => {
  assert.equal(manilaToday(new Date("2026-12-14T16:00:00Z")), "2026-12-15")
  assert.equal(manilaToday(new Date("2026-12-14T15:59:59Z")), "2026-12-14")
})

test("date params: real dates only, and the future is clamped to today", () => {
  const now = new Date("2026-12-14T17:00:00Z") // 2026-12-15 in Manila
  assert.ok(isValidDateParam("2026-12-15"))
  assert.ok(!isValidDateParam("2026-02-31"))
  assert.ok(!isValidDateParam("12/15/2026"))
  assert.ok(!isValidDateParam(""))
  assert.ok(isFutureDate("2026-12-16", now))
  assert.ok(!isFutureDate("2026-12-15", now))
  assert.equal(shiftDateParam(undefined, now), "2026-12-15")
  assert.equal(shiftDateParam("", now), "2026-12-15")
  assert.equal(shiftDateParam("garbage", now), "2026-12-15")
  assert.equal(shiftDateParam("2026-12-10", now), "2026-12-10")
  assert.equal(shiftDateParam("2026-12-15", now), "2026-12-15")
  assert.equal(shiftDateParam("2027-01-01", now), "2026-12-15")
})

test("sort: failed, failed then passed, not done, passed; then by name", () => {
  const rows = [
    { fullName: "Zed", status: "passed" },
    { fullName: "Ana", status: "not_done" },
    { fullName: "Bea", status: "failed_then_passed" },
    { fullName: "Cy", status: "failed" },
    { fullName: "Abe", status: "passed" },
    { fullName: null, status: "failed" },
  ]
  assert.deepEqual(
    sortShiftDrivers(rows).map((r) => `${r.status}:${r.fullName}`),
    ["failed:null", "failed:Cy", "failed_then_passed:Bea", "not_done:Ana", "passed:Abe", "passed:Zed"],
  )
  assert.equal(rows[0]!.fullName, "Zed", "input is not mutated")
})

const DRIVERS = [
  { status: "passed", municipality: "Luna" },
  { status: "failed", municipality: "Luna" },
  { status: "not_done", municipality: "Pudtol" },
  { status: "failed_then_passed", municipality: null },
  { status: "not_done", municipality: "Luna" },
]

test("counts follow the town filter", () => {
  assert.deepEqual(countShiftStatuses(DRIVERS, "all"), {
    passed: 1,
    failed: 1,
    failed_then_passed: 1,
    not_done: 2,
    total: 5,
  })
  assert.deepEqual(countShiftStatuses(DRIVERS, "Luna"), {
    passed: 1,
    failed: 1,
    failed_then_passed: 0,
    not_done: 1,
    total: 3,
  })
  assert.equal(countShiftStatuses(DRIVERS, "none").total, 1)
  assert.equal(countShiftStatuses([], "all").total, 0)
})

test("filter by town and status", () => {
  assert.equal(filterShiftDrivers(DRIVERS, "all", "all").length, 5)
  assert.equal(filterShiftDrivers(DRIVERS, "Luna", "not_done").length, 1)
  assert.equal(filterShiftDrivers(DRIVERS, "all", "not_done").length, 2)
  assert.equal(filterShiftDrivers(DRIVERS, "Pudtol", "failed").length, 0)
})

test("failed item ids become the server's labels, unknown ids stay visible", () => {
  const items = [
    { id: "rested", label: "I slept enough and feel rested." },
    { id: "tyres", label: "Tyres look OK — no flats or damage." },
  ]
  assert.deepEqual(failedItemLabels(["tyres", "rested", "mystery"], items), [
    "Tyres look OK — no flats or damage.",
    "I slept enough and feel rested.",
    "mystery",
  ])
  assert.deepEqual(failedItemLabels([], items), [])
})

test("check time is shown on the Manila clock", () => {
  assert.equal(formatCheckTime(null), "—")
  assert.equal(formatCheckTime("not a date"), "—")
  // 22:30 UTC is 6:30 am the next day in Manila.
  assert.match(formatCheckTime("2026-12-14T22:30:00Z"), /^6:30\s?am \(Manila\)$/i)
})
