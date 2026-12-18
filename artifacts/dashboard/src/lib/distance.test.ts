import assert from "node:assert/strict"
import test from "node:test"
import { formatKm, isFullyMeasured } from "./distance"

test("partial sources, GPS or road-matched, are shown as approximate", () => {
  assert.equal(formatKm(2.94, "osrm_match"), "2.9 km")
  assert.equal(formatKm(2.94, "gps"), "2.9 km")
  assert.equal(formatKm(2.94, "gps_partial"), "~2.9 km")
  assert.equal(formatKm(2.94, "osrm_partial"), "~2.9 km")
  assert.equal(formatKm(null, "osrm_match"), "—")
  assert.equal(formatKm(2.94, "no_gps"), "—")
})

test("only gps and osrm_match count as fully measured", () => {
  assert.equal(isFullyMeasured("gps"), true)
  assert.equal(isFullyMeasured("osrm_match"), true)
  for (const source of ["gps_partial", "osrm_partial", "no_gps", null, undefined] as const) {
    assert.equal(isFullyMeasured(source), false)
  }
})
