import assert from "node:assert/strict"
import test from "node:test"
import type { AdminEtrikeRoute } from "@workspace/api-client-react"
import {
  createRouteBody,
  etrikeAdminErrorText,
  manilaToday,
  municipalityFormValue,
  municipalitySelectValue,
  routeWaitingNow,
  upsertRouteInList,
  validateRouteDetails,
  type RouteDetailsForm,
} from "./etrike-routes"

test("today is the Manila date", () => {
  assert.equal(manilaToday(new Date("2026-12-22T15:59:59Z")), "2026-12-22")
  assert.equal(manilaToday(new Date("2026-12-22T16:00:00Z")), "2026-12-23")
})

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
  assert.equal(etrikeAdminErrorText(e("EJEEP_VEHICLE"), "f"), "This is the e-jeep's vehicle link and cannot be removed here.")
  assert.equal(etrikeAdminErrorText({ status: 400, data: { error: "Name too long" } }, "f"), "Name too long")
  assert.equal(etrikeAdminErrorText(new Error("boom"), "Could not save the route."), "Could not save the route.")
})
