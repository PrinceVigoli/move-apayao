import test from "node:test"
import assert from "node:assert/strict"
import {
  checkDriverExportRange,
  driverExportErrorMessage,
  driverExportFallbackFilename,
  driverExportRange,
  driverExportUrl,
} from "./driver-trip-export"

// 2026-12-17 04:00 UTC is 12:00 on 17 Dec in Manila.
const NOW = new Date("2026-12-17T04:00:00Z")

test("presets are Manila days", () => {
  assert.deepEqual(driverExportRange("this-month", NOW), { from: "2026-12-01", to: "2026-12-17" })
  assert.deepEqual(driverExportRange("last-month", NOW), { from: "2026-11-01", to: "2026-11-30" })
  assert.deepEqual(driverExportRange("this-year", NOW), { from: "2026-01-01", to: "2026-12-17" })
})

test("Manila's new year wins over UTC's", () => {
  // 20:00 UTC on 31 Dec is already 1 Jan in Manila.
  const late = new Date("2026-12-31T20:00:00Z")
  assert.deepEqual(driverExportRange("this-year", late), { from: "2027-01-01", to: "2027-01-01" })
})

test("custom range is checked, presets ignore it", () => {
  const none = { from: "", to: "" }
  assert.equal(checkDriverExportRange("custom", none, NOW).ok, false)
  assert.equal(checkDriverExportRange("custom", { from: "2025-01-01", to: "2026-12-17" }, NOW).ok, false)
  assert.equal(checkDriverExportRange("custom", { from: "2026-12-01", to: "2026-12-18" }, NOW).ok, false)
  assert.equal(checkDriverExportRange("custom", { from: "2026-01-01", to: "2026-12-17" }, NOW).ok, true)
  assert.equal(checkDriverExportRange("this-year", none, NOW).ok, true)
})

test("url and filename", () => {
  assert.equal(
    driverExportUrl("abc/1", "2026-12-01", "2026-12-17", "pdf", "https://api.example.com/"),
    "https://api.example.com/api/admin/drivers/abc%2F1/trips/export?from=2026-12-01&to=2026-12-17&format=pdf",
  )
  assert.equal(driverExportFallbackFilename("2026-12-01", "2026-12-17", "xlsx"), "move-trips-20261201-20261217.xlsx")
})

test("error wording", () => {
  assert.match(driverExportErrorMessage(null, null), /reach the server/)
  assert.equal(driverExportErrorMessage(404, null), "This driver isn't in your area.")
  assert.equal(driverExportErrorMessage(429, null), "Too many downloads. Wait a while and try again.")
  assert.equal(driverExportErrorMessage(429, { error: "Slow down" }), "Slow down")
  assert.equal(driverExportErrorMessage(400, { error: "from is in the future" }), "from is in the future")
  assert.equal(driverExportErrorMessage(500, null), "The trip history could not be made. Try again in a moment.")
})

test("a fault on the server: the person reads that the trip history could not be made, not 'Internal server error'", () => {
  assert.equal(driverExportErrorMessage(500, { error: "Internal server error" }), "The trip history could not be made. Try again in a moment.")
})
