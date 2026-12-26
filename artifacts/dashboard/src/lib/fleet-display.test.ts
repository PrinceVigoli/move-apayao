import assert from "node:assert/strict"
import test from "node:test"
import { activeTripLine, fleetFilterCounts, fleetScopeLine, matchesVehicleFilter, ratingText } from "./fleet-display"
import type { FleetDriver, FleetDriverStatus } from "./fleet"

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

test("a driver nobody has rated shows a dash, never 0.0", () => {
  assert.deepEqual(ratingText(0), { text: "—", spoken: "No rating" })
  assert.deepEqual(ratingText(4.25), { text: "4.3", spoken: "Rating 4.3 out of 5" })
})

test("the Fleet Map names the municipal admin's town; provincial roles get no scope line", () => {
  assert.equal(fleetScopeLine({ role: "municipal_admin", municipality: "Luna" }), "Drivers registered in Luna")
  assert.equal(fleetScopeLine({ role: "municipal_admin", municipality: null }), "Drivers registered in your municipality")
  assert.equal(fleetScopeLine({ role: "admin" }), null)
  assert.equal(fleetScopeLine({ role: "superadmin", municipality: "Luna" }), null)
  assert.equal(fleetScopeLine(null), null)
})

const d = (serviceClass: FleetDriver["serviceClass"], status: FleetDriverStatus) => ({ serviceClass, status })
const drivers = [d("ejeep", "available"), d("etrike", "available"), d("etrike", "offline"), d("ctrike", "on_trip"), d("ctrike", "available")]

test("vehicle filter matches the service class", () => {
  assert.equal(matchesVehicleFilter(d("etrike", "offline"), "etrike"), true)
  assert.equal(matchesVehicleFilter(d("etrike", "offline"), "ctrike"), false)
  assert.equal(matchesVehicleFilter(d("ejeep", "offline"), "all"), true)
})

test("each chip group counts the drivers passing the other filter", () => {
  assert.deepEqual(fleetFilterCounts(drivers, { status: "all", vehicle: "all" }),
    { status: { all: 5, available: 3, on_trip: 1, offline: 1 }, vehicle: { all: 5, ejeep: 1, etrike: 2, ctrike: 2 } })
  assert.deepEqual(fleetFilterCounts(drivers, { status: "available", vehicle: "etrike" }),
    { status: { all: 2, available: 1, on_trip: 0, offline: 1 }, vehicle: { all: 3, ejeep: 1, etrike: 1, ctrike: 1 } })
})
