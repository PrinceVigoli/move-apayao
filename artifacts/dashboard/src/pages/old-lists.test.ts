import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { after, before } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Route, Router } from "wouter"
import type { AdminEtrikeRoute } from "@workspace/api-client-react"
import { timeWords } from "../lib/dates"

const ana = { id: "u1", email: "ana@x.ph", fullName: "Ana Cruz", role: "admin", municipality: null, canViewWellness: false }
const at = "2026-12-28T02:00:00.000Z"
const driver = { userId: "d1", fullName: "Wilma Accad", phone: "0917 000 1109", vehicleType: "C-trike", capacity: 3, plateNumber: "CT-122", serviceClass: "ctrike", municipality: "Luna" }
const day = (date: string) => ({ date, trips: 14, walkUps: 6 })

type Page = {
  open: () => Promise<() => ReactNode>
  /** The address, when the page reads it, and its pattern. */
  at?: [address: string, pattern: string]
  /** What the server says, by the end of the address. */
  answers: Record<string, unknown>
  /** Must stay on the page. */
  stays: string[]
  /** Must be there when the list is ten minutes old. */
  later?: string[]
  failures: string[]
  /** Said besides when there is nothing at all to show. */
  alsoFails?: string[]
  /** Each reading is noted on the server, so the page does not ask again by itself. */
  asksOnce?: boolean
}
const pages: Record<string, Page> = {
  drivers: {
    open: async () => (await import("./drivers")).default,
    answers: {
      "/admin/drivers/live": { drivers: [{ ...driver, rating: 4.7, totalTrips: 143, status: "available", activeTrip: null, lastSeenSecondsAgo: 5, locationSource: "phone" }], generatedAt: at },
      "/admin/drivers/applications": { applications: [{ ...driver, userId: "d2", fullName: "Romy Ventura", email: "romy@x.ph", isActive: true, approvalStatus: "pending", createdAt: at, updatedAt: at }], counts: {} },
    },
    stays: ["0917 000 1109", "1 approved driver.", "Romy Ventura", "Review applications"],
    later: ["10m ago"],
    failures: ["The approved drivers could not be loaded", "Driver applications could not be loaded"],
    alsoFails: ["It is not known who is waiting for approval"],
  },
  "one driver": {
    open: async () => (await import("./driver-detail")).default,
    at: ["/drivers/d1", "/drivers/:id"],
    answers: {
      "/admin/drivers/d1": {
        driver: { ...driver, email: "wilma@x.ph", licenseNumber: "N01-22", approvalStatus: "approved", isActive: true, createdAt: at, status: "available" },
        ratings: { average: 4.7, count: 3, byStars: {}, tags: [] },
        trips: [],
      },
    },
    stays: ["Wilma Accad", "0917 000 1109", "Revoke access"],
    failures: ["Could not load this driver"],
    asksOnce: true,
  },
  "e-trike routes": {
    open: async () => (await import("./etrike-routes")).default,
    answers: {
      "/admin/etrike/routes": { routes: [{ id: 3, name: "Pudtol town loop", fare: 15, municipality: "Pudtol", description: null, isActive: true, stopsVersion: 1, stopCount: 9, liveVehicleCount: 2, polyline: null, assignments: [], stops: [] }] },
    },
    stays: ["Pudtol town loop"],
    failures: ["E-trike routes could not be loaded"],
  },
  terminals: {
    open: async () => (await import("./terminals")).default,
    answers: {
      "/admin/terminals": [{ id: 1, name: "Luna Public Market", lat: 18.3, lon: 121.3, radiusM: 80, status: "open", notes: null, waitingCount: 2, waitingByClass: {}, createdAt: at, updatedAt: at }],
      "/admin/terminals/stats": { today: "2026-12-28", days: 1, daily: [{ ...day("2026-12-28"), terminalId: 1 }] },
    },
    stays: ["Luna Public Market", "1 terminal, 1 open", "14"],
    failures: ["Terminals could not be loaded", "Trip counts could not be loaded"],
  },
  "charging stations": {
    open: async () => (await import("./charging-stations")).default,
    answers: {
      "/admin/charging-stations": [{ id: "s1", name: "Luna Charging Hub", lat: 18.3, lon: 121.3, serves: ["etrike"], chargerType: null, spots: 2, openingHours: null, contactName: "Rosa Tamayo", contactPhone: "0917 000 2201", notes: null, isActive: true, updatedAt: at }],
    },
    stays: ["Luna Charging Hub", "1 station, 1 active"],
    failures: ["Charging stations could not be loaded"],
  },
  trackers: {
    open: async () => (await import("./trackers")).default,
    answers: {
      "/admin/trackers": { trackers: [{ id: "t1", externalId: "867 300 041", label: "E-trike 1", protocol: "gt06", isActive: true, lastSeenAt: at, lastExternalVoltage: 26.4, createdAt: at, vehicleId: "v1", plateNumber: "ET-01", vehicleLabel: null, vehicleType: "e-trike", currentLat: null, currentLon: null, lastLocationAt: null, status: "online", openAlerts: [] }] },
      "/admin/tracker-alerts": { alerts: [{ id: 9, kind: "power_cut", deviceId: "t2", vehicleId: "v2", externalId: "867 300 042", deviceLabel: "E-trike 2", plateNumber: "ET-02", startedAt: at, endedAt: null, acknowledgedAt: null, acknowledgedById: null, acknowledgedByName: null }] },
    },
    stays: ["ET-01", "1 tracker", "ET-02"],
    failures: ["Trackers could not be loaded", "Tracker alerts could not be loaded"],
  },
  trips: {
    open: async () => (await import("./trips")).default,
    answers: {
      "/trips": { trips: [{ id: 412, passengerId: "p1", driverId: "d1", pickupAddress: "Luna public market, Luna", dropoffAddress: "Dagupan Gym, Luna", pickupLat: 18.3, pickupLon: 121.3, dropoffLat: 18.31, dropoffLon: 121.31, status: "completed", estimatedFare: 45, finalFare: 45, distanceKm: 2.5, requestedAt: at, createdAt: at, updatedAt: at }], total: 1 },
    },
    stays: ["Luna public market, Luna", "Showing 1 ride."],
    failures: ["The rides could not be loaded"],
  },
  "rides that have not ended": {
    open: async () => {
      const { RidesNotEnded } = await import("../components/rides-not-ended")
      return () => RidesNotEnded({ onShowAll() {} })
    },
    answers: { "/admin/trips/stuck": { trips: [{ id: 409, driverId: "d1", driverName: "Danilo Agbayani", status: "in_progress", since: at }], walkUps: [], ejeepRuns: [], stuckAfterMinutes: 180 } },
    // Its lines are parts of their own; this sentence stands below them only while there are rides.
    stays: ["Press the driver's name to see the phone number."],
    failures: ["The rides could not be loaded"],
  },
  feedback: {
    open: async () => (await import("./feedback")).default,
    answers: {
      "/feedback": { feedback: [{ id: 7, category: "bug", message: "The map is white", status: "open", reporterName: "Joel Malana", reporterEmail: "joel@x.ph", platform: "android", appVersion: "1.1.0", createdAt: at, updatedAt: at }] },
    },
    stays: ["The map is white", "1 item on this page"],
    failures: ["Could not load feedback"],
  },
  "account deletion": {
    open: async () => (await import("./account-deletion")).default,
    answers: {
      "/account-deletion/requests": { requests: [{ reference: "DEL-7", name: "Joel Malana", email: "joel@x.ph", role: "passenger", status: "pending", requestedAt: at, reason: null }] },
    },
    stays: ["Joel Malana", "1 request on this page"],
    failures: ["Account deletion requests could not be loaded"],
  },
  "e-jeep runs": {
    open: async () => (await import("./loops")).default,
    answers: {
      "/admin/fixed-loop/runs": { runs: [{ id: 3, serviceDate: "2026-12-28", direction: "outbound", unitLabel: "Unit 1", departureAt: at, arrivalAt: at, stops: [], status: "completed", currentStopIndex: 7, bookingOpen: false, distanceKm: 14.2, distanceSource: "gps" }] },
    },
    stays: ["Unit 1", "14.2 km"],
    failures: ["Runs for this date could not be loaded"],
  },
  "people who wait for an e-trike": {
    open: async () => {
      const { EtrikeRouteWaits } = await import("../components/etrike-route-panels")
      return () => EtrikeRouteWaits({ route: { id: 3, name: "Pudtol town loop" } as AdminEtrikeRoute })
    },
    answers: { "/admin/etrike/routes/3/waits": { routeId: 3, date: "2026-12-28", stops: [{ stopId: 1, name: "Pudtol Municipal Hall", waitingNow: 2, waits: 9, served: 6, expired: 1, cancelled: 0 }] } },
    stays: ["Pudtol Municipal Hall"],
    failures: ["Waiting counts could not be loaded"],
  },
  subscriptions: {
    open: async () => (await import("./subscriptions")).default,
    answers: {
      "/subscriptions": { subscriptions: [{ id: 5, userId: "d1", plan: "annual", status: "active", startsAt: at, expiresAt: at, createdAt: at }] },
      "/auth/users": { users: [{ id: "d1", fullName: "Wilma Accad", email: "wilma@x.ph", role: "driver" }] },
    },
    stays: ["Wilma Accad", "Showing 1 subscription."],
    failures: ["Subscriptions could not be loaded"],
  },
}

const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
before(() =>
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => (key === "moveapayao.admin.user" ? JSON.stringify(ana) : null), setItem() {}, removeItem() {} },
  }),
)
after(() => realStorage && Object.defineProperty(globalThis, "localStorage", realStorage))

for (const [name, { open, at: [address, pattern] = ["/", "/"], answers, stays, later = [], failures, alsoFails = [], asksOnce }] of Object.entries(pages)) {
  test(`the internet goes away while a page is open (${name}): the list stays, and the page says that it is old`, async (t) => {
    let away = false
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (away) throw new TypeError("Failed to fetch")
      const path = new URL(url, "https://x").pathname.replace(/^\/api/, "")
      if (path === "/auth/refresh") return Response.json({ accessToken: "token", expiresIn: 900 })
      if (path === "/auth/profile") return Response.json({ user: ana })
      return Response.json(answers[path] ?? {})
    })
    const Component = await open()
    const { AuthProvider } = await import("../lib/auth-context")
    const { NotUpToDate } = await import("../components/query-state")
    const { StatCard } = await import("../components/stat-card")
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, networkMode: "always" } } })
    const view = await run(Component, (node) =>
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          AuthProvider,
          null,
          createElement(Router, { hook: () => [address, () => {}], searchHook: () => "" } as never, createElement(Route, { path: pattern } as never, node)),
        ),
      ),
    )
    t.after(async () => {
      await view.end()
      client.clear()
    })
    const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
    /** Everything on the page, with what stands in the edges of its cards. */
    const parts = () => {
      const all = elementsIn(view.tree())
      return [...all, ...all.flatMap((el) => [el.props.footer, el.props.title, el.props.actions].flatMap((part) => elementsIn(part as ReactNode)))]
    }
    const text = () => parts().flatMap((el) => [textOf(el), textOf(el.props.footer as ReactNode), el.props.title, el.props.value]).filter((part) => typeof part === "string").join("|")
    const troubles = () => parts().filter((el) => el.props.onRetry !== undefined).map((el) => el.props.title)
    const numbers = () => parts().filter((el) => el.type === StatCard).map((el) => el.props.value)
    const old = () =>
      parts()
        .filter((el) => el.type === NotUpToDate)
        .flatMap((el) => elementsIn(NotUpToDate(el.props as never)))
        .map((el) => el.props.message)

    await settle()
    for (const words of stays) assert.ok(text().includes(words), `at first: ${words}`)
    assert.deepEqual([troubles(), old()], [[], []])

    away = true
    const tenMinutesAgo = Date.now() - 600_000
    for (const query of client.getQueryCache().getAll()) query.setState({ dataUpdatedAt: tenMinutesAgo })
    await act(async () => void client.refetchQueries())
    await settle()
    for (const words of [...stays, ...later]) assert.ok(text().includes(words), `without internet: ${words}`)
    const says = `What you see is from ${timeWords(new Date(tenMinutesAgo), new Date())}.${asksOnce ? "" : " The page keeps trying."}`
    assert.deepEqual([troubles(), old()], [[], failures.map(() => says)])

    // Opened without internet there is nothing to show, and that is no empty list.
    await act(async () => void client.resetQueries())
    await settle()
    assert.deepEqual(troubles().sort(), [...failures, ...alsoFails].sort())
    assert.deepEqual(old(), [])
    assert.deepEqual(numbers().filter((number) => number !== "—"), [], "nor a zero")
  })
}
