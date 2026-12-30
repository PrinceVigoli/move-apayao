import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getGetAdminWaitsQueryKey, getListActiveSosQueryKey, type WaitsResponse } from "@workspace/api-client-react"
import { presetRange } from "../lib/reports"

const SUMMARY = ["analytics-summary"]
const FLEET = ["admin-drivers-live"]
const { from, to } = presetRange("last-7")
const DAILY = ["daily-analytics", from, to]
const WAITS = getGetAdminWaitsQueryKey()
const SOS = getListActiveSosQueryKey()

const summary = {
  trips: { total: 90, completed: 80, cancelled: 5, inProgress: 4, totalRevenue: 4321 },
  users: { totalUsers: 60, passengers: 51, drivers: 20, admins: 2 },
  incidents: { total: 7, open: 0, openWithoutSos: 0, accidents: 1, floods: 2 },
}
const nobody = { count: 0, oldestAt: null }
/** So many open reports, and nothing else waits. */
const waits = (reports = 0): WaitsResponse => ({
  checkedAt: new Date().toISOString(),
  municipality: null,
  reports: { count: reports, oldestAt: reports ? "2026-12-22T01:00:00.000Z" : null, fromPassengers: reports, fromDrivers: 0 },
  rides: { ...nobody, oldest: null },
  applications: nobody,
  deletions: nobody,
  feedback: { ...nobody, fromPassengers: 0, fromDrivers: 0 },
  trackers: nobody,
  officePhone: { townsWithout: [] },
  emergencyPhones: { missing: [] },
})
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
  client.setQueryData(WAITS, waits())
  client.setQueryData(SOS, { items: [], serverTime: new Date().toISOString() })
  change(client)
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Router, { ssrPath: "/" }, createElement(Overview))))
  return { html, text: html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|").replaceAll("&quot;", '"') }
}

const lose = (client: QueryClient, queryKey: readonly unknown[]) => {
  client.removeQueries({ queryKey })
  client.getQueryCache().build(client, { queryKey }).setState({ status: "error", error: new Error("Failed to fetch") })
}
const newestTryFails = (client: QueryClient, queryKey: readonly unknown[]) =>
  client.getQueryCache().find({ queryKey })!.setState({ status: "error", error: new Error("Failed to fetch") })
const NOT_KNOWN = "The page could not check it. It tries again by itself."
const CARDS = ["Rides now", "Recorded fare", "Active drivers", "Open reports"]

test("a quiet day: the date, a list that says that nothing waits, and the numbers", async () => {
  const { text } = await firstPage()
  assert.match(text, /^\|Overview\|[A-Z][a-z]+day, \d{1,2} [A-Z][a-z]+ \d{4}\|To do today\|Updated a moment ago\|Nothing waits for you\|Checked: SOS, /)
  assert.match(text, /\|Rides now\|4\|/)
  assert.match(text, /\|Active drivers\|1 of 20\|/)
  assert.match(text, /\|Open reports\|0\|1 accident and 2 floods reported so far\|/)
  assert.doesNotMatch(text, /Could not be loaded/)
})

test("after an update was taken back the older server does not know what waits: the page says so, and all other numbers are there", async () => {
  const { text } = await firstPage((client) => lose(client, WAITS))
  assert.ok(text.includes(`|It is not known what waits|${NOT_KNOWN}|`), text)
  assert.match(text, /\|Open reports\|—\|Could not be loaded\.\|/)
  assert.match(text, /\|Rides now\|4\|/)
  assert.doesNotMatch(text, /undefined|Nothing waits for you\||Some numbers could not be loaded/)
})

test("an SOS that somebody takes care of is not 'Nothing waits for you'", async () => {
  const { text } = await firstPage((client) => client.setQueryData(SOS, { items: [sos(1, "reviewing")], serverTime: new Date().toISOString() }))
  assert.match(text, /\|SOS from Wilma Accad is not closed\|/)
  assert.doesNotMatch(text, /Nothing waits for you\||you: SOS/)
})

test("an SOS nobody has taken: the page says from whom, and opens it", async () => {
  const { html, text } = await firstPage((client) => client.setQueryData(SOS, { items: [sos(1, "open")], serverTime: new Date().toISOString() }))
  assert.match(text, /\|SOS from Wilma Accad\|[^|]+ ago\. Nobody has taken it yet\.\|Open\|/)
  assert.match(html, /<a[^>]*href="\/sos\/1"[^>]*>Open</)
})

test("an open SOS is not also an open report, and the list and the number say the same", async () => {
  const { html, text } = await firstPage((client) => {
    client.setQueryData(SOS, { items: [sos(1, "open")], serverTime: new Date().toISOString() })
    // The other numbers are from another moment and count the SOS too.
    client.setQueryData(SUMMARY, { ...summary, incidents: { ...summary.incidents, open: 5, openWithoutSos: 4 } })
    client.setQueryData(WAITS, waits(2))
  })
  assert.match(text, /\|2 reports from passengers are open\|/, "the list")
  assert.match(text, /\|Open reports\|2\|1 accident and 2 floods reported so far\|/, "the number")
  assert.match(html, /<a href="\/incidents\?status=open"[^>]*>(?:<[^>]*>)*Open reports</, "it opens what it counts")
  assert.match(html, /<a href="\/trips\?show=in_progress"[^>]*>(?:<[^>]*>)*Rides now</, "and so does this one")
})

test("numbers that did not load are dashes with 'Could not be loaded.', never 0", async () => {
  const { text } = await firstPage((client) => [SUMMARY, WAITS].forEach((key) => lose(client, key)))
  for (const label of CARDS) assert.match(text, new RegExp(`\\|${label}\\|—\\|Could not be loaded\\.\\|`), label)
  for (const label of ["Completed rides", "Registered passengers", "Registered drivers", "Reports and SOS"]) assert.match(text, new RegExp(`\\|${label}\\|—\\|`), label)
  // The list has its own sentence. This one belongs to the cards and stands right above them.
  assert.match(text, /\|Some numbers could not be loaded\|The page keeps trying\.\|Try again\|Rides now\|/)
  assert.doesNotMatch(text, /Nothing waits for you\||\|0\||0 accidents|0%|₱0/)
})

test("while the numbers load there is no 0 either", async () => {
  const { text } = await firstPage((client) => [SUMMARY, WAITS].forEach((queryKey) => client.removeQueries({ queryKey })))
  assert.match(text, /\|Checking what waits…\|/)
  for (const label of CARDS) assert.match(text, new RegExp(`\\|${label}\\|Loading\\|`), label)
  assert.doesNotMatch(text, /Nothing waits|\|0\||0 accidents|0%|₱0|Could not be loaded/)
})

test("open reports: while the answer is old the card keeps its number like the list, but an old 0 is not known", async () => {
  const hourAgo = { updatedAt: Date.now() - 3_600_000 }
  const failed = (count: number) => firstPage((client) => {
    client.setQueryData(WAITS, waits(count))
    newestTryFails(client, WAITS)
  })
  const fromBefore = (count: number) => firstPage((client) => client.setQueryData(WAITS, waits(count), hourAgo))
  for (const old of [failed, fromBefore]) {
    const two = (await old(2)).text
    assert.match(two, /\|2 reports from passengers are open\|/)
    assert.match(two, /\|Open reports\|2\|1 accident and 2 floods reported so far\|/)
    assert.match((await old(0)).text, /\|Open reports\|—\|Could not be loaded\.\|/)
  }
})

test("the server could not check the reports: the list says so, and the card has no 0", async () => {
  const { text } = await firstPage((client) => client.setQueryData(WAITS, { ...waits(), reports: null }))
  assert.match(text, /\|Could not check: reports\.\|Try again\|/)
  assert.match(text, /\|Open reports\|—\|Could not be loaded\.\|/)
})

test("the number of the reports is known, only the small line under it is not: nobody reads that the number could not be loaded", async () => {
  const { text } = await firstPage((client) => {
    client.setQueryData(WAITS, waits(2))
    lose(client, SUMMARY)
  })
  assert.match(text, /\|Open reports\|2\|/)
  assert.doesNotMatch(text, /\|Open reports\|2\|Could not be loaded/)
})

test("an old 'no SOS' is no news: when the newest try fails, or none came for a while, the page says so", async () => {
  const failed = await firstPage((client) => newestTryFails(client, SOS))
  const old = await firstPage((client) => client.setQueryData(SOS, { items: [], serverTime: "" }, { updatedAt: Date.now() - 60_000 }))
  for (const { text } of [failed, old]) {
    assert.match(text, /\|Could not check for SOS\.\|Try again\|/)
    assert.doesNotMatch(text, /Nothing waits for you\||you: SOS/)
  }
})

test("an SOS that is known stays on the page while the server is away", async () => {
  const { text } = await firstPage((client) => {
    client.setQueryData(SOS, { items: [sos(1, "open")], serverTime: "" })
    newestTryFails(client, SOS)
  })
  assert.match(text, /\|SOS from Wilma Accad\|[^|]+ nobody had taken it\.\|Open\|/)
})

test("the page speaks of rides and reports, whatever it can show", async () => {
  const everything = [SUMMARY, FLEET, DAILY, WAITS, SOS]
  for (const change of [
    () => {},
    (client: QueryClient) => everything.forEach((key) => lose(client, key)),
    (client: QueryClient) => everything.forEach((queryKey) => client.removeQueries({ queryKey })),
  ]) {
    const { text } = await firstPage(change)
    assert.match(text, /\|Rides per day\|/)
    assert.doesNotMatch(text, /\btrips?\b|incident/i)
  }
})
