import assert from "node:assert/strict"
import test from "node:test"
import { activeTripLine, fleetScopeLine } from "./fleet-display"

test("a provincial admin sees the trip, its drop-off and the Trips link", () => {
  assert.deepEqual(activeTripLine({ id: 12, dropoffAddress: "Luna Plaza" }, { provincial: true }), {
    text: "Trip #12 to Luna Plaza",
    showTripsLink: true,
  })
  assert.deepEqual(activeTripLine({ id: 12, dropoffAddress: null }, { provincial: true }), {
    text: "Trip #12 to destination",
    showTripsLink: true,
  })
  assert.equal(activeTripLine(null, { provincial: true }), null)
})

test("a municipal admin's popup has no trip line: no passenger drop-off and no Trips link", () => {
  // Even if a drop-off ever arrived, it is not shown to them.
  assert.equal(activeTripLine({ id: 12, dropoffAddress: "Luna Plaza" }, { provincial: false }), null)
  assert.equal(activeTripLine({ id: 12, dropoffAddress: null }, { provincial: false }), null)
  assert.equal(activeTripLine(undefined, { provincial: false }), null)
})

test("the Fleet Map names the municipal admin's town; provincial roles get no scope line", () => {
  assert.equal(fleetScopeLine({ role: "municipal_admin", municipality: "Luna" }), "Drivers registered in Luna")
  assert.equal(fleetScopeLine({ role: "municipal_admin", municipality: null }), "Drivers registered in your municipality")
  assert.equal(fleetScopeLine({ role: "admin" }), null)
  assert.equal(fleetScopeLine({ role: "superadmin", municipality: "Luna" }), null)
  assert.equal(fleetScopeLine(null), null)
})
