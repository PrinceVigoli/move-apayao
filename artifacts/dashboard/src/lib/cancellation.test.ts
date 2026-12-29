import assert from "node:assert/strict"
import test from "node:test"
import {
  AdminCancelReason,
  DriverCancelReason,
  PassengerCancelReason,
  SystemCancelReason,
} from "@workspace/api-client-react"
import {
  CANCEL_REASON_LABEL,
  buildTripFilterParams,
  cancelActorLabel,
  cancelReasonLabel,
  formatCancelRate,
  manilaDate,
  manilaRangeFromDays,
  reasonRows,
  tripFilterKey,
  tripListSource,
  reasonFilterLabel,
  REASON_FILTER_GROUPS,
} from "./cancellation"

test("every server reason code has a label", () => {
  for (const set of [PassengerCancelReason, DriverCancelReason, AdminCancelReason, SystemCancelReason]) {
    for (const code of Object.values(set)) {
      assert.ok(CANCEL_REASON_LABEL[code], `missing label for ${code}`)
    }
  }
})

test("cancelReasonLabel handles known, legacy, unknown and missing codes", () => {
  assert.equal(cancelReasonLabel("passenger_no_show"), "Passenger no-show")
  assert.equal(cancelReasonLabel("admin_force_close"), "Admin: force close")
  assert.equal(cancelReasonLabel("some_new_code"), "Some new code")
  assert.equal(cancelReasonLabel(null), "No reason recorded")
  assert.equal(cancelReasonLabel(""), "No reason recorded")
})

test("a fare the passenger did not take is named, and can be filtered under Passenger", () => {
  assert.equal(cancelReasonLabel("fare_change_declined"), "New fare not accepted")
  const groups = REASON_FILTER_GROUPS.filter((g) => g.reasons.includes("fare_change_declined"))
  assert.deepEqual(groups.map((g) => g.actor), ["passenger"])
  assert.equal(reasonFilterLabel("fare_change_declined"), "New fare not accepted")
})

test("cancelActorLabel", () => {
  assert.equal(cancelActorLabel("passenger"), "Passenger")
  assert.equal(cancelActorLabel("system"), "System")
  assert.equal(cancelActorLabel(undefined), "Unknown")
  assert.equal(cancelActorLabel("robot"), "robot")
})

test("buildTripFilterParams: no filters leaves only the page", () => {
  assert.deepEqual(
    buildTripFilterParams({ status: "all", cancelledBy: "all", reason: "all" }, { limit: 50, offset: 0 }),
    { limit: 50, offset: 0 },
  )
})

test("buildTripFilterParams: a status alone passes through", () => {
  assert.deepEqual(
    buildTripFilterParams({ status: "completed", cancelledBy: "all", reason: "all" }, { limit: 50, offset: 0 }),
    { limit: 50, offset: 0, status: "completed" },
  )
})

test("buildTripFilterParams: a cancel filter forces status cancelled", () => {
  assert.deepEqual(
    buildTripFilterParams({ status: "completed", cancelledBy: "driver", reason: "vehicle_problem" }, { limit: 50, offset: 0 }),
    { limit: 50, offset: 0, status: "cancelled", cancelledByRole: "driver", cancelReasonCode: "vehicle_problem" },
  )
  assert.deepEqual(
    buildTripFilterParams({ status: "all", cancelledBy: "all", reason: "changed_mind" }, { limit: 50, offset: 0 }),
    { limit: 50, offset: 0, status: "cancelled", cancelReasonCode: "changed_mind" },
  )
})

test("buildTripFilterParams ignores an unknown actor", () => {
  assert.deepEqual(
    buildTripFilterParams({ status: "all", cancelledBy: "robot", reason: "all" }, { limit: 10, offset: 20 }),
    { limit: 10, offset: 20 },
  )
})

test("tripListSource: only the unfiltered list uses /trips", () => {
  assert.equal(tripListSource({}), "trips")
  assert.equal(tripListSource({ status: "cancelled" }), "analytics")
  assert.equal(tripListSource({ status: "completed" }), "analytics")
  assert.equal(tripListSource({ cancelledByRole: "driver" }), "analytics")
  assert.equal(tripListSource({ cancelReasonCode: "other" }), "analytics")
  // Clearing "cancelled by" after choosing it leaves status cancelled: still server-side.
  const p = buildTripFilterParams({ status: "cancelled", cancelledBy: "all", reason: "all" }, { limit: 50, offset: 0 })
  assert.equal(tripListSource(p), "analytics")
  assert.equal(tripListSource(buildTripFilterParams({ status: "all", cancelledBy: "all", reason: "all" }, { limit: 50, offset: 0 })), "trips")
})

test("reasonFilterLabel marks the reasons only older trips have", () => {
  assert.equal(reasonFilterLabel("admin_force_close"), "Admin: force close (no longer used)")
  assert.equal(reasonFilterLabel("no_driver_available"), "No driver available (no longer used)")
  assert.equal(reasonFilterLabel("vehicle_problem"), "Vehicle problem")
  const all = REASON_FILTER_GROUPS.flatMap((g) => g.reasons)
  assert.ok(all.includes("admin_force_close") && all.includes("no_driver_available"))
})

test("tripFilterKey changes with each filter", () => {
  const a = tripFilterKey({ limit: 50, offset: 0 })
  const b = tripFilterKey({ limit: 50, offset: 0, status: "cancelled", cancelledByRole: "system" })
  assert.notDeepEqual(a, b)
})

test("manilaDate uses the Manila calendar, not UTC", () => {
  // 17:00 UTC on the 14th is 01:00 on the 15th in Manila.
  assert.equal(manilaDate(new Date("2026-12-14T17:00:00Z")), "2026-12-15")
  assert.equal(manilaDate(new Date("2026-12-14T15:59:00Z")), "2026-12-14")
})

test("manilaRangeFromDays covers N Manila days ending today", () => {
  const now = new Date("2026-12-14T17:00:00Z") // 2026-12-15 in Manila
  assert.deepEqual(manilaRangeFromDays(30, now), { startDate: "2026-11-16", endDate: "2026-12-15" })
  assert.deepEqual(manilaRangeFromDays(1, now), { startDate: "2026-12-15", endDate: "2026-12-15" })
  assert.deepEqual(manilaRangeFromDays(7, new Date("2027-01-03T04:00:00Z")), {
    startDate: "2026-12-28",
    endDate: "2027-01-03",
  })
})

test("formatCancelRate", () => {
  assert.equal(formatCancelRate(0), "0%")
  assert.equal(formatCancelRate(0.125), "12.5%")
  assert.equal(formatCancelRate(1), "100%")
  assert.equal(formatCancelRate(Number.NaN), "0%")
  assert.equal(formatCancelRate(null), "0%")
})

test("reasonRows sorts by count then label, drops zeros, and computes shares", () => {
  const rows = reasonRows(
    [
      { reason: "other", count: 1 },
      { reason: "vehicle_problem", count: 3 },
      { reason: "cannot_reach_pickup", count: 1 },
      { reason: "unsafe_passenger", count: 0 },
    ],
    5,
  )
  assert.deepEqual(rows.map((r) => r.reason), ["vehicle_problem", "cannot_reach_pickup", "other"])
  assert.equal(rows[0].share, 0.6)
  assert.equal(rows[0].label, "Vehicle problem")
  assert.deepEqual(reasonRows([], 0), [])
  assert.equal(reasonRows([{ reason: "other", count: 2 }], 0)[0].share, 0)
})
