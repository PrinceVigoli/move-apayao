import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"

async function tripsPage(ssrSearch: string, ids: number[] = []) {
  const { default: Trips } = await import("./trips")
  const client = new QueryClient()
  const trips = ids.map((id) => ({ id, status: "completed", pickupLat: 18, pickupLon: 121, dropoffLat: 18, dropoffLon: 121, pickupAddress: `House ${id}`, dropoffAddress: "Market", createdAt: "2026-12-28T04:00:00.000Z", requestedAt: "2026-12-28T04:00:00.000Z" }))
  client.setQueryData(["list-trips", 50, 0], { trips })
  const page = createElement(Router, { ssrPath: "/trips", ssrSearch }, createElement(Trips))
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, page))
}
const searchField = async (ssrSearch: string) =>
  /<input[^>]*type="search"[^>]*>/.exec(await tripsPage(ssrSearch))?.[0].match(/value="([^"]*)"/)?.[1]
const shownIds = (html: string) => [...html.matchAll(/>#(\d+)<\/td>/g)].map((m) => Number(m[1]))

test("a number with # finds that one ride, a number without it every ride with these digits", async () => {
  const ids = [410, 141, 41]
  assert.deepEqual(shownIds(await tripsPage("find=%2341", ids)), [41])
  assert.deepEqual(shownIds(await tripsPage("find=41", ids)), ids)
})

test("a ride that is too old for this list says so, instead of \"no match\"", async () => {
  const html = await tripsPage("find=%237", [410, 141])
  assert.match(html, />Trip #7 is not among the latest 50 trips</)
  assert.match(html, />Older trips are not listed here\.</)
})

test("the SOS page leads to one ride: its number already stands in the search field", async () => {
  assert.equal(await searchField("find=%23410"), "#410")
  assert.equal(await searchField(""), "")
  assert.equal(await searchField("other=1"), "")
})
