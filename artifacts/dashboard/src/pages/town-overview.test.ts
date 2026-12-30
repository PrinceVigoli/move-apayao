import "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getGetAdminWaitsQueryKey, getListActiveSosQueryKey, type WaitsResponse } from "@workspace/api-client-react"

// Monday, 28 December 2026, 6:12 PM in Manila, as in the drawing the owner said yes to.
const NOW = Date.parse("2026-12-28T10:12:00Z")
// The clock of the page starts when it is loaded.
mock.timers.enable({ apis: ["Date"], now: NOW })
const { default: TownOverview } = await import("./town-overview")
const { ToDoCard, TodayLine } = await import("../components/to-do-card")

/** What the server tells a town: these parts, and only about itself. */
const LUNA: WaitsResponse = {
  checkedAt: new Date(NOW).toISOString(),
  municipality: "Luna",
  applications: { count: 1, oldestAt: "2026-12-27T02:00:00Z" },
  officePhone: { townsWithout: ["Luna"] },
  emergencyPhones: { missing: [] },
}

test("the first page of a town: the date and what waits in the town, and nothing else", () => {
  const client = new QueryClient()
  client.setQueryData(getGetAdminWaitsQueryKey(), LUNA)
  client.setQueryData(getListActiveSosQueryKey(), { items: [], serverTime: LUNA.checkedAt })
  const page = createElement(Router, { ssrPath: "/" }, createElement(TownOverview))
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, page))
  client.clear()
  assert.deepEqual(
    html
      .replaceAll("&#x27;", "'")
      .split(/(?:<[^>]*>)+/)
      .filter(Boolean),
    [
      "Overview",
      "Monday, 28 December 2026",
      "To do today",
      "Updated a moment ago",
      "Drivers from Luna can't call the office",
      "There is no number for Luna and none for the provincial office.",
      "Add it",
      "1 new driver waits for your yes",
      "Waiting since 27 December.",
      "Check",
      "Nothing waits for you: SOS.",
    ],
  )
})

test("the page asks the server nothing by itself, so nothing that is closed for a town", async (t) => {
  const asked: string[] = []
  t.mock.method(globalThis, "fetch", async (address: string) => {
    asked.push(address)
    return new Response("{}", { status: 403 })
  })
  for (const part of [TownOverview, ToDoCard, TodayLine]) {
    const client = new QueryClient()
    const { end } = await run(part, (node) => createElement(QueryClientProvider, { client }, node))
    await end()
    client.clear()
  }
  assert.deepEqual(asked, [])
})
