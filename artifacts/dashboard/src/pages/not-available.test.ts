import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"

/** The button that leads away from a page that is closed for this account. */
async function wayOut(t: TestContext, role: string) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => JSON.stringify({ id: "a1", email: "office@example.ph", role, municipality: "Luna" }) },
    configurable: true,
  })
  const { default: NotAvailable } = await import("./not-available")
  const { AuthProvider } = await import("../lib/auth-context")
  const page = createElement(
    AuthProvider,
    null,
    createElement(Router, { ssrPath: "/audit-logs" }, createElement(NotAvailable)),
  )
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, page))
  const [, href, words] = /<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/.exec(html)!
  return [words, href]
}

test("the way out of a closed page is called like the page that it opens", async (t) => {
  assert.deepEqual(await wayOut(t, "admin"), ["Go to Overview", "/"])
  assert.deepEqual(await wayOut(t, "municipal_admin"), ["Go to Overview", "/"])
  assert.deepEqual(await wayOut(t, "developer"), ["Go to GIS intelligence", "/gis-intelligence"])
})
