import assert from "node:assert/strict"
import test from "node:test"
import type { AdminEtrikeRoute, DriverApplication } from "@workspace/api-client-react"
import {
  assignableEtrikeDrivers,
  createRouteBody,
  deactivateWarning,
  detailsFormFor,
  detailsSavedBaseline,
  discardNewRouteWarning,
  etrikeAdminErrorText,
  etrikeChangeErrorText,
  municipalityFormValue,
  municipalitySelectValue,
  routeWaitingNow,
  updateRouteBody,
  upsertRouteInList,
  validateRouteDetails,
  waitTotals,
  type RouteDetailsForm,
} from "./etrike-routes"

test("route details: names, peso fares and towns", () => {
  assert.deepEqual(validateRouteDetails({ name: "  Luna   Loop ", fare: "15", description: "  ", municipality: "" }),
    { ok: true, value: { name: "Luna Loop", fare: 15, description: null, municipality: null } })
  const fare = (f: string) => { const r = validateRouteDetails({ name: "A", fare: f, description: "", municipality: "" }); return r.ok ? r.value.fare : r.errors.fare }
  assert.equal(fare("15.50"), 15.5)
  for (const bad of ["", "15,50", "₱15", "abc"]) assert.equal(fare(bad), "Enter the fare in pesos, e.g. 15.", bad)
  for (const bad of ["0", "-2"]) assert.equal(fare(bad), "The fare must be more than ₱0.", bad)
  assert.equal(fare("15.555"), "Use at most 2 decimal places.")
  assert.equal(fare("1000"), 1000)
  assert.equal(fare("1000.01"), "The fare must be at most ₱1,000.")
  const err = (f: Partial<RouteDetailsForm>) => { const r = validateRouteDetails({ name: "A", fare: "15", description: "", municipality: "", ...f }); return r.ok ? null : r.errors }
  assert.deepEqual(err({ name: " " }), { name: "Enter a route name." })
  assert.deepEqual(err({ name: "x".repeat(121) }), { name: "Use at most 120 characters (now 121)." })
  assert.deepEqual(err({ description: "x".repeat(1001) }), { description: "Use at most 1000 characters (now 1001)." })
  assert.deepEqual(err({ municipality: "Atlantis" }), { municipality: "Choose a municipality from the list." })
  assert.equal(err({ municipality: "Luna" }), null)
  assert.deepEqual([municipalitySelectValue(""), municipalitySelectValue("Luna"), municipalityFormValue("none"), municipalityFormValue("Luna")], ["none", "Luna", "", "Luna"])
})

test("create body, list upsert and waiting count", () => {
  const stops = [{ name: "Stop 1", lat: 18.1, lon: 121.1, isEnd: false }, { name: "Stop 2", lat: 18.2, lon: 121.2, isEnd: false }]
  assert.deepEqual(createRouteBody({ name: "Luna Loop", fare: 15, description: null, municipality: "Luna" }, stops),
    { name: "Luna Loop", fare: 15, municipality: "Luna", stops })
  assert.equal(routeWaitingNow({ stops: [{ waitingCount: 2 }, { waitingCount: 0 }, { waitingCount: 3 }] as AdminEtrikeRoute["stops"] }), 5)
  const rt = (id: number, stopsVersion: number) => ({ id, stopsVersion }) as AdminEtrikeRoute
  assert.deepEqual(upsertRouteInList({ routes: [rt(3, 1), rt(4, 1)] }, rt(3, 2)), { routes: [rt(3, 2), rt(4, 1)] })
  assert.deepEqual(upsertRouteInList({ routes: [rt(3, 1)] }, rt(5, 1)), { routes: [rt(3, 1), rt(5, 1)] })
  assert.equal(upsertRouteInList(undefined, rt(5, 1)), undefined)
})

test("admin error texts name the contract codes; other errors show the server text or the fallback", () => {
  const e = (code: string) => ({ status: 409, data: { code, error: "x" } })
  assert.equal(etrikeAdminErrorText(e("STOPS_VERSION_CONFLICT"), "f"), "Another admin changed these stops. Load the latest stops, then make your change again.")
  assert.equal(etrikeAdminErrorText(e("ALREADY_ASSIGNED"), "f"), "This driver already serves an e-trike route. Remove them from that route first.")
  assert.equal(etrikeAdminErrorText(e("EJEEP_VEHICLE"), "f"), "This vehicle runs the e-jeep and can't be removed here.")
  assert.equal(etrikeAdminErrorText({ status: 400, data: { error: "Name too long" } }, "f"), "Name too long")
  assert.equal(etrikeAdminErrorText(new Error("boom"), "Could not save the route."), "Could not save the route.")
})

test("a fault on the server: the person reads what could not be done, not 'Internal server error'", () => {
  assert.equal(etrikeAdminErrorText({ status: 500, data: { error: "Internal server error" } }, "Could not save the route."), "Could not save the route.")
})

const r = { id: 3, name: "Luna Loop", fare: 15.5, municipality: "Luna", description: null, isActive: true, stopsVersion: 2,
  stopCount: 2, liveVehicleCount: 0, polyline: null, assignments: [],
  stops: [{ waitingCount: 2 }, { waitingCount: 0 }] } as unknown as AdminEtrikeRoute
test("a change of a route without an answer may be saved, and sending it again does no harm", () => {
  for (const [error, why] of [
    [new TypeError("Failed to fetch"), "The server did not answer. Check your connection and try again."],
    [{ status: 500, data: { error: "Internal server error" } }, "The server has a problem. Try again in a moment."],
  ] as const) {
    assert.equal(etrikeChangeErrorText(error, "Could not assign this driver."), `It is not sure that this was saved. ${why}`)
  }
  assert.equal(etrikeChangeErrorText({ status: 409, data: { code: "ALREADY_ASSIGNED" } }, "f"), "This driver already serves an e-trike route. Remove them from that route first.")
  assert.equal(etrikeChangeErrorText({ status: 403, data: null }, "Could not assign this driver."), "Could not assign this driver.")
})

test("details form and update body: only what changed", () => {
  assert.deepEqual(detailsFormFor(r), { name: "Luna Loop", fare: "15.5", description: "", municipality: "Luna" })
  const same = { name: "Luna Loop", fare: 15.5, description: null, municipality: "Luna" as const }
  assert.equal(updateRouteBody(r, same), null)
  assert.deepEqual(updateRouteBody(r, { ...same, fare: 20, name: "Luna Town Loop" }), { name: "Luna Town Loop", fare: 20 })
  assert.deepEqual(updateRouteBody(r, { ...same, municipality: null }), { municipality: null })
  const described = { ...r, description: "Riverside" } as AdminEtrikeRoute
  assert.deepEqual(updateRouteBody(described, same), { description: null })
})
test("Details saves diff against the route as the tab opened it, so another admin's newer fare is not undone", () => {
  // The tab opened at fare 15.5; another admin then saved fare 20 and the poll brought it in.
  const polled = { ...r, fare: 20 } as AdminEtrikeRoute
  // This admin edits only the name; the form still holds the fare it opened with.
  const edited = { name: "Luna Town Loop", fare: 15.5, description: null, municipality: "Luna" as const }
  assert.deepEqual(updateRouteBody(polled, edited), { name: "Luna Town Loop", fare: 15.5 }, "diffing the polled route sends the old fare back")
  assert.deepEqual(updateRouteBody(r, edited), { name: "Luna Town Loop" })
  // Once saved, the snapshot takes the sent fields: nothing is left to send and the fare stays out.
  const saved = detailsSavedBaseline(r, { name: "Luna Town Loop" })
  assert.equal(updateRouteBody(saved, edited), null)
  assert.deepEqual(saved, { ...r, name: "Luna Town Loop" })
  assert.deepEqual(detailsSavedBaseline(described(), { description: null, municipality: null }), { ...described(), description: null, municipality: null })
  // Turning the route on or off is not a detail the form edits.
  assert.deepEqual(detailsSavedBaseline(r, { isActive: false }), r)
})
function described() {
  return { ...r, description: "Riverside" } as AdminEtrikeRoute
}
test("closing the new-route dialog asks first only when stops are on the map", () => {
  assert.equal(discardNewRouteWarning(0), null)
  assert.equal(discardNewRouteWarning(1), "Close without creating this route? The stop you placed on the map will be lost.")
  assert.equal(discardNewRouteWarning(3), "Close without creating this route? The 3 stops you placed on the map will be lost.")
})
test("turning a route off says who is waiting", () => {
  assert.equal(deactivateWarning(r), "2 passengers waiting on this route are told their wait ended. The route disappears from the passenger app until you turn it back on.")
  assert.equal(deactivateWarning({ stops: [{ waitingCount: 1 }] } as AdminEtrikeRoute), "1 passenger waiting on this route is told their wait ended. The route disappears from the passenger app until you turn it back on.")
  assert.equal(deactivateWarning({ stops: [] }), "No one is waiting on this route. It disappears from the passenger app until you turn it back on.")
})
test("only approved, active e-trike drivers who serve no route can be assigned", () => {
  const a = (userId: string, fullName: string, over: Partial<DriverApplication> = {}) =>
    ({ userId, fullName, email: `${userId}@x.ph`, approvalStatus: "approved", isActive: true, serviceClass: "etrike", ...over }) as DriverApplication
  const apps = [a("u1", "Ana"), a("u2", "Carl", { serviceClass: "ctrike" }), a("u3", "Dina", { approvalStatus: "pending" }),
    a("u4", "Eli", { isActive: false }), a("u5", "Ben"), a("u6", "Abe")]
  const routes = [{ assignments: [] }, { assignments: [{ vehicleId: 9, driverId: "u5", driverName: "Ben", plateNumber: null }] }]
  assert.deepEqual(assignableEtrikeDrivers(apps, routes).map((x) => x.fullName), ["Abe", "Ana"])
})
test("wait totals add up the stops", () => {
  const stats = { routeId: 3, date: "2026-12-22", stops: [
    { stopId: 1, name: "A", waitingNow: 1, waits: 5, served: 3, expired: 1, cancelled: 0 },
    { stopId: 2, name: "B", waitingNow: 0, waits: 2, served: 1, expired: 0, cancelled: 1 } ] }
  assert.deepEqual(waitTotals(stats), { waitingNow: 1, waits: 7, served: 4, expired: 1, cancelled: 1 })
})
