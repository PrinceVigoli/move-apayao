import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getGetAdminDriverEarningsQueryKey, type DriverEarningsResponse, type EarningsTrip } from "@workspace/api-client-react"

const trip = (id: number, over: Partial<EarningsTrip> = {}): EarningsTrip => ({
  id, source: "app", completedAt: "2026-12-28T10:05:00.000Z", pickupLabel: "Luna Market", dropoffLabel: "Pudtol Hall",
  routeKm: 3, pickupKm: 1, km: 3.2, kmMeasured: true, passengers: 2, fare: 60, fareLabel: "Cash collected", breakdown: null, ...over,
})
const earnings: DriverEarningsResponse = {
  period: { period: "today", from: "2026-12-28", to: "2026-12-28", timezone: "Asia/Manila" } as DriverEarningsResponse["period"],
  totals: {
    trips: 2, walkUps: 1, fare: 90, base: 40, distance: 20, extraPassengers: 0, rounding: 0, minimumTopUp: 0, unexplained: 0,
    walkUpFare: 30, km: 3.2, unmeasuredTrips: 1, passengers: 3, onlineMinutes: null,
  } as DriverEarningsResponse["totals"],
  byDay: [{ date: "2026-12-28", trips: 2, km: 3.2, fare: 90 }] as DriverEarningsResponse["byDay"],
  trips: [
    trip(1),
    trip(2, { source: "walk_up", pickupLabel: null, dropoffLabel: null, km: null, fare: 30, fareLabel: "Walk-up fare (entered by you)" }),
  ],
  tripsTotal: 2,
  nextOffset: null,
}

/** The trips table as rows of cells, and everything else that can be read on the tab. */
async function earningsOf(t: TestContext, reader: object) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => JSON.stringify({ id: "a1", email: "office@example.ph", ...reader }) },
    configurable: true,
  })
  const { DriverEarningsTab } = await import("./driver-earnings-tab")
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient()
  client.setQueryData(getGetAdminDriverEarningsQueryKey("d1", { period: "today", offset: 0, limit: 50 }), earnings)
  const tab = createElement(DriverEarningsTab, { driverId: "d1", serviceClass: "ctrike" })
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, tab)))
  const table = html.match(/<table(?:(?!<table)[\s\S])*>Completed<[\s\S]*?<\/table>/)![0]
  const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(([row]) =>
    [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(([, cell]) => cell!.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()),
  )
  return { html, rows }
}

test("the province reads where a ride went", async (t) => {
  const { rows } = await earningsOf(t, { role: "admin" })
  assert.deepEqual(rows.map((row) => row[2]), ["Route", "Luna Market to Pudtol Hall", "Walk-up"])
})

test("a town admin reads neither the pickup nor the drop-off, only the kind of trip, also when the server sent both", async (t) => {
  const { html, rows } = await earningsOf(t, { role: "municipal_admin", municipality: "Luna" })
  assert.deepEqual(rows.map((row) => row[2]), ["Trip", "App trip", "Walk-up"])
  assert.ok(rows.every((row) => row.length === rows[0]!.length))
  assert.doesNotMatch(html, /Luna Market|Pudtol Hall|[Dd]rop-off/)
})

test("days and times are written as everywhere, and a walk-up fare says who entered it", async (t) => {
  const { html, rows } = await earningsOf(t, { role: "admin" })
  assert.equal(rows[1]![1], "28 Dec 2026 6:05 PM")
  assert.match(html, />28 Dec 2026<\/td>/, "the list by day")
  assert.equal(rows[2]!.at(-1), "₱30.00 Entered by the driver")
})
