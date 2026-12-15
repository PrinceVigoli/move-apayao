import assert from "node:assert/strict"
import test from "node:test"
import {
  badgeLabel,
  formatDuration,
  formatRelativeSeen,
  trackerStatusChip,
  vehiclePositionUrl,
  formatVoltage,
} from "./tracker-display"

const NOW = Date.parse("2026-12-15T12:00:00Z")
const ago = (ms: number) => new Date(NOW - ms).toISOString()

test("formatDuration", () => {
  assert.equal(formatDuration(30_000), "under 1m")
  assert.equal(formatDuration(5 * 60_000), "5m")
  assert.equal(formatDuration(60 * 60_000), "1h")
  assert.equal(formatDuration(190 * 60_000), "3h 10m")
  assert.equal(formatDuration(28 * 3_600_000), "1d 4h")
  assert.equal(formatDuration(48 * 3_600_000), "2d")
})

test("formatRelativeSeen", () => {
  assert.equal(formatRelativeSeen(null, NOW), "Never")
  assert.equal(formatRelativeSeen(ago(10_000), NOW), "just now")
  assert.equal(formatRelativeSeen(ago(7 * 60_000), NOW), "7m ago")
  assert.equal(formatRelativeSeen(ago(-5000), NOW), "just now")
})

test("trackerStatusChip", () => {
  assert.deepEqual(trackerStatusChip("online", null, NOW), { label: "Online", tone: "green" })
  assert.deepEqual(trackerStatusChip("silent", ago(95 * 60_000), NOW), { label: "Silent for 1h 35m", tone: "red" })
  assert.deepEqual(trackerStatusChip("silent", null, NOW), { label: "Silent", tone: "red" })
  assert.equal(trackerStatusChip("power_cut", null, NOW).label, "Power cut")
  assert.equal(trackerStatusChip("never_reported", null, NOW).label, "Never reported")
  assert.equal(trackerStatusChip("inactive", null, NOW).label, "Inactive")
})

test("badgeLabel", () => {
  assert.equal(badgeLabel(undefined), null)
  assert.equal(badgeLabel(0), null)
  assert.equal(badgeLabel(3), "3")
  assert.equal(badgeLabel(120), "99+")
})

test("vehiclePositionUrl and formatVoltage", () => {
  assert.equal(vehiclePositionUrl(null, 121), null)
  assert.equal(vehiclePositionUrl(18.1, 121.2), "https://www.google.com/maps?q=18.1,121.2")
  assert.equal(formatVoltage(null), "—")
  assert.equal(formatVoltage(12.04), "12.0 V")
})
