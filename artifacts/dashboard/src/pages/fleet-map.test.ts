import "../test-support/render"
import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test, { type TestContext } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

// This page is about the map, so it gets a map key.
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    if (!url.includes("/lib/google-maps.ts") || !result.source) return result
    return { ...result, source: `import.meta.env = { VITE_GOOGLE_MAPS_BROWSER_API_KEY: "a-key" };${result.source.toString()}` }
  },
})

const LIVE = ["admin-drivers-live"]
const driver = {
  userId: "d1", fullName: "Rosa Tamayo", phone: null, vehicleType: "tricycle", capacity: 4, plateNumber: "ABC 123", serviceClass: "ctrike",
  municipality: "Luna", rating: 0, totalTrips: 0, vehicleId: null, lat: 18.3, lon: 121.3, lastLocationAt: null, lastSeenSecondsAgo: 20,
  locationSource: "smartphone_gps", smartphoneLastLocationAt: null, smartphoneLastSeenSecondsAgo: null, status: "available", activeTrip: null,
}
const answer = (drivers: unknown[]) => ({ drivers, generatedAt: "2026-12-28T10:00:00.000Z" })

async function fleetPage(t: TestContext, prepare: (client: QueryClient) => void) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => JSON.stringify({ id: "a1", email: "office@example.ph", role: "admin" }) },
    configurable: true,
  })
  const { default: FleetMapPage } = await import("./fleet-map")
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })
  prepare(client)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(FleetMapPage))))
}

test("the map stands in a box with a height of its own: 420 px on a phone, from lg at least a part of the page", async (t) => {
  const html = await fleetPage(t, (client) => client.setQueryData(LIVE, answer([driver])))
  // A map is as high as its box says. In a box that only has a least height it was 0 high.
  const box = html.match(/<div class="([^"]*)"><div class="absolute inset-0"><div[^>]*data-testid="map"/)?.[1]?.split(" ")
  assert.ok(box, "the map fills a box")
  assert.ok(box.includes("relative"), "the map measures this box, no other one")
  assert.ok(box.includes("h-[420px]"))
  assert.ok(box.includes("lg:flex-1") && box.includes("lg:h-auto"), "from lg it fills the page")
  assert.ok(box.some((name) => /^lg:min-h-\[\d+rem\]$/.test(name)), "and never less than this")
  // From 768 px on they stood side by side: beside the menu and the list 128 px were left for the map.
  assert.doesNotMatch(html.slice(html.indexOf("Drivers</h2>") - 900), /class="[^"]*md:(flex-row|w-80|order-1)/)
  assert.match(html, /class="[^"]*lg:flex-row/)
})

test("a driver with a passenger is on a ride: in the choices, in the list and under the map", async (t) => {
  const html = await fleetPage(t, (client) => client.setQueryData(LIVE, answer([{ ...driver, status: "on_trip", activeTrip: { id: 410, dropoffAddress: null } }])))
  const text = html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|")
  assert.equal(text.split("|On a ride|").length - 1, 3, text)
  assert.doesNotMatch(text, /\btrip\b/i)
})

test("a server that can't be reached never reads as an office without drivers", async (t) => {
  const failed = await fleetPage(t, (client) =>
    client.getQueryCache().build(client, { queryKey: LIVE }).setState({ status: "error", error: new Error("Failed to fetch") }),
  )
  assert.match(failed, /The positions could not be loaded/)
  assert.match(failed, /Try again/)
  assert.doesNotMatch(failed, /No drivers to show|0 of 0/)
})

test("positions that are not updating any more are not called live", async (t) => {
  const live = await fleetPage(t, (client) => client.setQueryData(LIVE, answer([driver])))
  assert.match(live, /Live · updated/)
  const old = await fleetPage(t, (client) => {
    client.setQueryData(LIVE, answer([driver]), { updatedAt: Date.now() - 300_000 })
  })
  assert.match(old, /Rosa Tamayo/)
  assert.match(old, /Not updating · last update/)
  assert.match(old, /seen 5m ago/, "20 seconds before a list that is five minutes old")
  assert.doesNotMatch(old, /Live · updated/)
})

test("three rounds without an answer are not live either, though no question has failed yet", async (t) => {
  const since = (seconds: number) =>
    fleetPage(t, (client) => client.setQueryData(LIVE, answer([driver]), { updatedAt: Date.now() - seconds * 1000 }))
  assert.match(await since(40), /Live · updated/)
  assert.match(await since(50), /Not updating · last update/)
})
