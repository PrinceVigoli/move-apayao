import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { afterEach, beforeEach, mock, test } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { InfoWindow, Marker } from "@vis.gl/react-google-maps"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"

// This page is about the map, so it gets a map key.
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    if (!url.includes("/lib/google-maps.ts") || !result.source) return result
    return { ...result, source: `import.meta.env = { VITE_GOOGLE_MAPS_BROWSER_API_KEY: "a-key" };${result.source.toString()}` }
  },
})
// The markers ask the document for their colours.
Object.assign(globalThis, { getComputedStyle: () => ({ getPropertyValue: () => "" }) })

const ANA = { id: "a1", email: "office@example.ph", fullName: "Ana Cruz", role: "admin", municipality: null, canViewWellness: false }
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => JSON.stringify(ANA), setItem() {}, removeItem() {} },
})

const rosa = {
  userId: "d1", fullName: "Rosa Tamayo", phone: null, vehicleType: "tricycle", capacity: 4, plateNumber: "ABC 123", serviceClass: "ctrike",
  municipality: "Luna", rating: 0, totalTrips: 0, vehicleId: null, lat: 18.3, lon: 121.3, lastLocationAt: null, lastSeenSecondsAgo: 20,
  locationSource: "smartphone_gps", smartphoneLastLocationAt: null, smartphoneLastSeenSecondsAgo: null, status: "available", activeTrip: null,
}
const nilo = { ...rosa, userId: "d2", fullName: "Nilo Bariuan", lat: 18.1, lon: 121.1 }
/** Rosa ten minutes later: somewhere else, and without a signal. */
const rosaLater = { ...rosa, lat: 18.5, lon: 121.4, status: "offline", lastSeenSecondsAgo: 600 }

/** The drivers the server knows at the moment. */
let drivers: unknown[]
/** The line takes every question and brings no answer. */
let hangs = false
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "https://office.example").pathname
  if (path === "/api/auth/refresh") return Response.json({ accessToken: "t", expiresIn: 900 })
  if (path === "/api/auth/profile") return Response.json({ user: ANA })
  assert.equal(path, "/api/admin/drivers/live")
  if (hangs) return new Promise(() => {})
  return Response.json({ drivers, generatedAt: "2026-12-28T10:00:00.000Z" })
}) as typeof fetch

/** Lets time pass, with everything that happens in it. */
async function seconds(count: number) {
  for (let past = 0; past <= count; past++) {
    await act(async () => {
      mock.timers.tick(past === 0 ? 0 : 1000)
      for (let turn = 0; turn < 4; turn++) await new Promise(setImmediate)
    })
  }
}

let client: QueryClient
let view: Awaited<ReturnType<typeof run>>
beforeEach(async () => {
  mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.parse("2026-12-28T10:00:00Z") })
  client = new QueryClient()
  drivers = [nilo, rosa]
  hangs = false
  const { default: FleetMapPage } = await import("./fleet-map")
  const { AuthProvider } = await import("../lib/auth-context")
  view = await run(
    () => FleetMapPage(),
    (node: ReactNode) => createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, node)),
  )
  await seconds(1)
})
afterEach(async () => {
  await view.end()
  client.clear()
  // A question on its way ends only now, and sets one more timer.
  await new Promise(setImmediate)
  mock.timers.reset()
})

const find = (match: (props: Record<string, unknown>, type: unknown) => boolean) =>
  elementsIn(view.tree()).find((element) => match(element.props, element.type))?.props
const press = (handler: unknown) => act(async () => (handler as () => void)())
const pressMarker = (name: string) => press(find((props, type) => type === Marker && String(props.title).startsWith(name))!.onClick)
const pressRow = (id: string) => press(find((props) => props.onPick !== undefined && (props.driver as typeof rosa).userId === id)!.onPick)
const popup = () => find((_, type) => type === InfoWindow)
const popupHtml = () => renderToStaticMarkup(createElement(Router, { ssrPath: "/fleet" }, popup()!.children as ReactNode))
const popupText = () => popupHtml().replace(/<[^>]*>/g, "|").replace(/\|+/g, "|")

test("an open pop-up on the map shows where the driver is now and the newest status, and closes when the driver is no longer in the list", async () => {
  await pressMarker("Rosa Tamayo")
  assert.deepEqual(popup()!.position, { lat: 18.3, lng: 121.3 })
  assert.match(popupText(), /\|Rosa Tamayo\|.*\|Available\|seen 20s ago\|/)

  drivers = [nilo, rosaLater]
  await seconds(16)
  assert.deepEqual(popup()!.position, { lat: 18.5, lng: 121.4 })
  assert.match(popupText(), /\|Rosa Tamayo\|.*\|Offline\|seen 10m ago\|/)

  drivers = [nilo]
  await seconds(16)
  assert.equal(popup(), undefined)
})

test("the pop-up of a driver with a passenger leads to this one ride, not to the list of all", async () => {
  drivers = [nilo, { ...rosa, status: "on_trip", activeTrip: { id: 410, dropoffAddress: "Dagupan Gym, Luna" } }]
  await seconds(16)
  await pressMarker("Rosa Tamayo")
  assert.match(popupText(), /\|On a ride\|.*\|Trip #410 to Dagupan Gym, Luna \|Show the ride\|/)
  assert.match(popupHtml(), /<a[^>]*href="\/trips\?find=%23410"[^>]*>Show the ride</)
})

test("the line hangs and no question has failed yet: the rows of the list count on, like the line above them", async () => {
  const listAge = () => find((props) => props.onPick !== undefined)!.listAge as number
  hangs = true
  await seconds(40)
  assert.equal(listAge(), 0)
  await seconds(10)
  const age = listAge()
  assert.ok(age > 45, `${age} seconds`)
  await seconds(10)
  assert.ok(listAge() > age + 4, `${listAge()} seconds`)
})

test("the driver of an open pop-up drives on: the map stays where somebody moved it, until the driver is picked again", async () => {
  // The map library opens the pop-up again at each new place. That moves the map and can take the keyboard.
  const opens = () => ({ movesTheMap: !popup()!.disableAutoPan, takesTheKeyboard: popup()!.shouldFocus !== false })
  await pressMarker("Rosa Tamayo")
  assert.deepEqual(opens(), { movesTheMap: true, takesTheKeyboard: true })
  // The place of a parked vehicle goes back and forth, also to where it was picked.
  for (const now of [rosaLater, rosa, rosaLater]) {
    drivers = [nilo, now]
    await seconds(16)
    assert.deepEqual(opens(), { movesTheMap: false, takesTheKeyboard: false }, `at ${now.lat}`)
  }
  await pressRow("d1")
  assert.deepEqual(opens(), { movesTheMap: true, takesTheKeyboard: true })
  assert.deepEqual(popup()!.position, { lat: 18.5, lng: 121.4 })
  await press(popup()!.onCloseClick)
  assert.equal(popup(), undefined)
})
