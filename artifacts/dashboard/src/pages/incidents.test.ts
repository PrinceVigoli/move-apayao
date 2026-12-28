import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { getListIncidentsQueryKey, type IncidentReport } from "@workspace/api-client-react"

const report = (id: number, over: Partial<IncidentReport> = {}): IncidentReport => ({
  id, reporterId: "r1", type: "flood", lat: 18.3, lon: 121.4, severity: "low", status: "open", createdAt: "2026-12-28T10:05:00.000Z", ...over,
})
const everything = getListIncidentsQueryKey({ limit: 50, offset: 0 })
const onlySos = getListIncidentsQueryKey({ limit: 50, offset: 0, type: "sos" })
const lists = (...reports: IncidentReport[]) => (client: QueryClient) => {
  for (const key of [everything, onlySos]) client.setQueryData(key, { reports, limit: 50, offset: 0 })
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
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })
  prepare(client)
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(Router, { ssrPath: "/incidents", ssrSearch }, createElement(Incidents)))),
  )
  return { html, text: html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|") }
}

const luna = { role: "municipal_admin", municipality: "Luna" }

test("an SOS row says who may close it and leads to its page", async (t) => {
  const sos = report(7, { type: "sos", severity: "critical", vehiclePlate: "CT-122" })
  const province = await incidentsPage(t, lists(sos))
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
  const failed = await incidentsPage(t, (client) =>
    client.getQueryCache().build(client, { queryKey: everything }).setState({ status: "error", error: new Error("Failed to fetch") }),
  )
  t.after(() => onlineManager.setOnline(true))
  onlineManager.setOnline(false)
  // Without internet the browser sends nothing: no answer and no error either.
  const offline = await incidentsPage(t, () => {})
  for (const { text } of [failed, offline]) {
    assert.match(text, /\|The reports could not be loaded\|/)
    assert.match(text, /\|Try again\|/)
    assert.doesNotMatch(text, /No reports yet|None open|Showing 0/)
  }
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
  assert.match((await incidentsPage(t, lists())).text, /\|No reports yet\|/)
  assert.match((await incidentsPage(t, lists(), luna)).text, /\|No SOS from your town yet\|/)
  const { text } = await incidentsPage(t, lists(), { role: "admin" }, "type=sos")
  assert.match(text, /\|Nothing fits the filter\|/)
  assert.match(text, /\|Clear filters\|/)
})
