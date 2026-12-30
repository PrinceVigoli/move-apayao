import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getListIncidentsQueryKey, type IncidentReport, type WaitsResponse } from "@workspace/api-client-react"
import { WAITS_QUERY } from "../lib/waits-query"

const report = (id: number, over: Partial<IncidentReport> = {}): IncidentReport => ({
  id, reporterId: "r1", type: "flood", lat: 18.3, lon: 121.4, severity: "low", status: "open", createdAt: "2026-12-28T10:05:00.000Z", ...over,
})
const everything = getListIncidentsQueryKey({ limit: 100, offset: 0, withoutSos: true })
const open = getListIncidentsQueryKey({ limit: 100, offset: 0, withoutSos: true, status: "open" })
const onlySos = getListIncidentsQueryKey({ limit: 100, offset: 0, type: "sos" })
const floods = getListIncidentsQueryKey({ limit: 100, offset: 0, type: "flood" })
/** The same answer to each of these questions, as from a server that knows neither `withoutSos` nor `status`. */
const lists = (...reports: IncidentReport[]) => (client: QueryClient) => {
  for (const key of [everything, open, onlySos, floods]) client.setQueryData(key, { reports, limit: 100, offset: 0 })
}

async function incidentsPage(t: TestContext, prepare: (client: QueryClient) => void, user: object = { role: "admin" }, ssrSearch = "") {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => JSON.stringify({ id: "a1", email: "office@example.ph", ...user }) },
    configurable: true,
  })
  const { default: Incidents } = await import("./incidents")
  const { AuthProvider } = await import("../lib/auth-context")
  // What is put in here counts as read just now.
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false, staleTime: Infinity } } })
  prepare(client)
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(Router, { ssrPath: "/incidents", ssrSearch }, createElement(Incidents)))),
  )
  return { html, text: html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|").replaceAll("&quot;", '"') }
}

const luna = { role: "municipal_admin", municipality: "Luna" }

test("an SOS row says who may close it and leads to its page", async (t) => {
  const sos = report(7, { type: "sos", severity: "critical", vehiclePlate: "CT-122" })
  const province = await incidentsPage(t, lists(sos), { role: "admin" }, "type=sos")
  assert.match(province.text, /\|Nobody has taken it yet\|You can close it on its page\.\|/)
  assert.match(province.html, /<a[^>]*href="\/sos\/7"[^>]*>Open SOS</)
  const town = await incidentsPage(t, lists(sos), luna)
  assert.match(town.text, /\|Nobody has taken it yet\|Only the provincial office can close it\.\|/)
  assert.match(town.html, /<a[^>]*href="\/sos\/7"[^>]*>Open SOS</)
  assert.doesNotMatch(town.text, /cknowledge|esolve/)
})

test("times are written as everywhere on this page", async (t) => {
  const { text } = await incidentsPage(t, lists(report(12)))
  assert.match(text, /\|28 Dec 2026, 6:05 PM\|/)
})

test("a list that could not be loaded never reads as 'no reports'", async (t) => {
  const { text } = await incidentsPage(t, (client) =>
    client.getQueryCache().build(client, { queryKey: everything }).setState({ status: "error", error: new Error("Failed to fetch") }),
  )
  assert.match(text, /\|The reports could not be loaded\|/)
  assert.match(text, /\|Try again\|/)
  assert.doesNotMatch(text, /No reports yet|None open|Showing 0/)
})

test("a list that is not updating any more stays, and says so", async (t) => {
  const { text } = await incidentsPage(t, (client) => {
    lists(report(12))(client)
    client.getQueryCache().find({ queryKey: everything })!.setState({ status: "error", error: new Error("Failed to fetch") })
  })
  assert.match(text, /\|The list is not up to date\|/)
  assert.match(text, /\|Flood\|/)
})

test("an empty list is told apart from a filter that finds nothing", async (t) => {
  const empty = async (search: string, user?: object) => (await incidentsPage(t, lists(), user, search)).text
  const button = /\|(Clear filters|Show all reports)\|/
  for (const [search, user, words] of [["", undefined, "No reports yet"], ["type=sos", undefined, "No SOS yet"], ["", luna, "No SOS from your town yet"]] as const) {
    const text = await empty(search, user)
    assert.ok(text.includes(`|${words}|`), text)
    assert.doesNotMatch(text, button)
  }
  assert.match(await empty("type=flood"), /\|Nothing fits the filter\|Clear filters\|/)
  assert.match(await empty("status=open"), /\|No open reports\|Show all reports\|/)
})

test("the first page leads to exactly the open reports, and one sentence says how they leave it", async (t) => {
  const { text } = await incidentsPage(t, lists(report(12), report(11, { type: "accident", status: "reviewing" }), report(10, { type: "sos" })), { role: "admin" }, "status=open")
  assert.match(text, /\|Reports from people\|/)
  assert.match(text, /\|Reports\|1 report\|Choose "Reviewing" when you start with a report and "Resolved" when it is done\.\|/)
  assert.match(text, /\|Flood\|/)
  assert.doesNotMatch(text, /\|Accident\||\|SOS\||looks only/, "also when an older server does not know the filter")
  assert.doesNotMatch(text, /Showing/, "the number stands above the list already")
})

test("all reports are those of people; the SOS stand under 'SOS history', for the province as for a town", async (t) => {
  const rows = lists(report(12), report(10, { type: "sos", status: "resolved" }))
  const { html, text: all } = await incidentsPage(t, rows)
  assert.match(all, /\|Reports from people\|.*\|Reports\|1 open in the latest 1\|/)
  assert.match(html, /Past SOS stand under <a[^>]*href="\/incidents\?type=sos"[^>]*>SOS history<\/a>\./)
  assert.doesNotMatch(all, /\|SOS\||Choose "Reviewing"/)
  const history = (await incidentsPage(t, rows, { role: "admin" }, "type=sos")).text
  assert.match(history, /\|SOS history\|Past and current SOS from all drivers\.\|.*\|SOS\|None still open in the latest 1\|/)
  assert.doesNotMatch(history, /\|Flood\||Past SOS stand/)
  assert.match((await incidentsPage(t, rows, luna)).text, /\|SOS history\|.*\|SOS\|None still open in the latest 1\|/)
})

test("while reports are open, a box above every other list leads to them", async (t) => {
  const waits = (count: number, municipality: WaitsResponse["municipality"] = null): WaitsResponse => ({
    checkedAt: "2026-12-28T10:06:00.000Z",
    municipality,
    ...(municipality === null && { reports: { count, oldestAt: null, fromPassengers: count, fromDrivers: 0 } }),
    applications: { count: 1, oldestAt: null },
    officePhone: { townsWithout: [] },
    emergencyPhones: { missing: [] },
  })
  const box = async (search: string, answer?: WaitsResponse, user?: object) => {
    const { html } = await incidentsPage(
      t,
      (client) => {
        lists(report(12))(client)
        if (answer) client.setQueryData(WAITS_QUERY.queryKey, answer)
      },
      user,
      search,
    )
    return /aria-label="(Read: [^"]*)"[^>]*href="([^"]*)"/.exec(html)?.slice(1)
  }
  const twoOpen = ["Read: 2 reports from passengers are open", "/incidents?status=open"]
  for (const search of ["", "type=flood", "type=sos", "type=flood&status=open"]) assert.deepEqual(await box(search, waits(2)), twoOpen, search)
  assert.equal(await box("status=open", waits(2)), undefined, "the page shows exactly these")
  assert.equal(await box("", waits(0)), undefined)
  assert.equal(await box(""), undefined, "not known")
  assert.equal(await box("", waits(0, "Luna"), luna), undefined)
})
