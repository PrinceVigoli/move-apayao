import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"

async function searchField(ssrSearch: string) {
  const { default: Trips } = await import("./trips")
  const page = createElement(Router, { ssrPath: "/trips", ssrSearch }, createElement(Trips))
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, page))
  return /<input[^>]*type="search"[^>]*>/.exec(html)?.[0].match(/value="([^"]*)"/)?.[1]
}

test("the SOS page leads to one ride: its number already stands in the search field", async () => {
  assert.equal(await searchField("find=410"), "410")
  assert.equal(await searchField(""), "")
  assert.equal(await searchField("other=1"), "")
})
