import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getListActiveSosQueryKey, getListTrackerAlertsQueryKey } from "@workspace/api-client-react"
import { presetRange } from "../lib/reports"

const SUMMARY = ["analytics-summary"]
const FLEET = ["admin-drivers-live"]
const { from, to } = presetRange("last-7")
const DAILY = ["daily-analytics", from, to]
const TRACKERS = getListTrackerAlertsQueryKey({ status: "open" })
const SOS = getListActiveSosQueryKey()

const summary = {
  trips: { total: 90, completed: 80, cancelled: 5, inProgress: 4, totalRevenue: 4321 },
  users: { totalUsers: 60, passengers: 51, drivers: 20, admins: 2 },
  incidents: { total: 7, open: 0, openWithoutSos: 0, accidents: 1, floods: 2 },
}
const sos = (id: number, status: string) => ({
  id, status, createdAt: "2026-12-28T04:00:00.000Z", driver: { name: "Wilma Accad" }, plate: null, acknowledgedBy: null, cancelledByReporter: false,
})

/** Everything loaded and quiet; `change` makes the case. */
async function firstPage(change: (client: QueryClient) => void = () => {}) {
  const { default: Overview } = await import("./index")
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })
  client.setQueryData(SUMMARY, summary)
  client.setQueryData(FLEET, { drivers: [{ status: "available" }, { status: "offline" }], generatedAt: "" })
  client.setQueryData(DAILY, { dailyTrips: [], dailyDistance: [], etrikeGpsKmFrom: null, startDate: from, endDate: to })
  client.setQueryData(TRACKERS, { alerts: [], unacknowledgedOpenCount: 0 })
  client.setQueryData(SOS, { items: [], serverTime: new Date().toISOString() })
  change(client)
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Router, { ssrPath: "/" }, createElement(Overview))))
  return { html, text: html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|").replaceAll("&quot;", '"') }
}

const lose = (client: QueryClient, queryKey: readonly unknown[]) => {
  client.removeQueries({ queryKey })
  client.getQueryCache().build(client, { queryKey }).setState({ status: "error", error: new Error("Failed to fetch") })
}

test("a quiet day: the numbers and 'All clear'", async () => {
  const { text } = await firstPage()
  assert.match(text, /\|All clear\|/)
  assert.match(text, /\|Active trips\|4\|/)
  assert.match(text, /\|Active drivers\|1 of 20\|/)
  assert.match(text, /\|SOS alerts not taken yet\|No SOS now\.\|0\|/)
  assert.doesNotMatch(text, /Could not be loaded/)
})

test("after an update was taken back the older server does not tell the SOS from the other reports: no word from the machine", async () => {
  const { text } = await firstPage((client) => {
    const { openWithoutSos: _, ...incidents } = summary.incidents
    client.setQueryData(SUMMARY, { ...summary, incidents: { ...incidents, open: 3 } })
  })
  assert.match(text, /\|Open incidents\|3\|/)
  assert.doesNotMatch(text, /undefined/)
})

test("an SOS that somebody takes care of is not 'All clear'", async () => {
  const { text } = await firstPage((client) => client.setQueryData(SOS, { items: [sos(1, "reviewing")], serverTime: new Date().toISOString() }))
  assert.doesNotMatch(text, /All clear/)
  assert.match(text, /\|SOS alerts not taken yet\|1 SOS is being taken care of\.\|0\|/)
})

test("an SOS nobody has taken: the page says what to do", async () => {
  const { text } = await firstPage((client) => client.setQueryData(SOS, { items: [sos(1, "open")], serverTime: new Date().toISOString() }))
  assert.match(text, /\|SOS alerts not taken yet\|Open it and press "I take it"\.\|1\|/)
  assert.doesNotMatch(text, /cknowledged and/)
})

test("an open SOS is not also an open incident: it has a line of its own", async () => {
  const { text } = await firstPage((client) => {
    client.setQueryData(SOS, { items: [sos(1, "open")], serverTime: new Date().toISOString() })
    client.setQueryData(SUMMARY, { ...summary, incidents: { ...summary.incidents, open: 3, openWithoutSos: 2 } })
  })
  assert.match(text, /\|Open incidents\|Accidents, floods and other reports that wait\.\|2\|/, "the row in Needs attention")
  assert.match(text, /\|Open incidents\|2\|1 accident and 2 floods reported so far\|/, "the number")
})

test("numbers that did not load are dashes with 'Could not be loaded.', never 0", async () => {
  const { text } = await firstPage((client) => [SUMMARY, TRACKERS].forEach((key) => lose(client, key)))
  for (const label of ["Active trips", "Recorded fare", "Active drivers", "Open incidents"]) {
    assert.match(text, new RegExp(`\\|${label}\\|—\\|Could not be loaded\\.\\|`), label)
  }
  for (const label of ["Open incidents", "Tracker alerts not acknowledged"]) {
    assert.match(text, new RegExp(`\\|${label}\\|Could not be loaded\\.\\|—\\|`), "the row in Needs attention")
  }
  for (const label of ["Completed trips", "Registered passengers", "Registered drivers"]) assert.match(text, new RegExp(`\\|${label}\\|—\\|`), label)
  assert.match(text, /Some numbers could not be loaded/)
  assert.doesNotMatch(text, /All clear|\|0\|0|0 accidents|0%|₱0/)
})

test("while the numbers load there is no 0 either", async () => {
  const { text } = await firstPage((client) => client.removeQueries({ queryKey: SUMMARY }))
  assert.doesNotMatch(text, /All clear|0 accidents|0%|₱0|Could not be loaded/)
})

test("an old 'no SOS' is no news: when the newest try fails, or none came for a while, the page says so", async () => {
  const failed = await firstPage((client) => {
    client.getQueryCache().find({ queryKey: SOS })!.setState({ status: "error", error: new Error("Failed to fetch") })
  })
  const old = await firstPage((client) => client.setQueryData(SOS, { items: [], serverTime: "" }, { updatedAt: Date.now() - 60_000 }))
  for (const { text } of [failed, old]) {
    assert.match(text, /\|SOS alerts not taken yet\|Could not be loaded\.\|—\|/)
    assert.doesNotMatch(text, /All clear|No SOS now/)
  }
})

test("an SOS that is known stays on the page while the server is away", async () => {
  const { text } = await firstPage((client) => {
    client.setQueryData(SOS, { items: [sos(1, "open")], serverTime: "" })
    client.getQueryCache().find({ queryKey: SOS })!.setState({ status: "error", error: new Error("Failed to fetch") })
  })
  assert.match(text, /\|SOS alerts not taken yet\|Open it and press "I take it"\.\|1\|/)
})
