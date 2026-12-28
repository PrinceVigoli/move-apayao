import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { getListActiveSosQueryKey, type AdminSos } from "@workspace/api-client-react"
import { Router } from "wouter"
import { SOS_NOW, aPlace, anSos, fromOlderServer, takenSos } from "../test-support/sos"

const LIST = getListActiveSosQueryKey()
type Prepare = (client: QueryClient) => void
const read = (...items: AdminSos[]): Prepare => (client) =>
  void client.setQueryData(LIST, { items, serverTime: new Date(SOS_NOW + 5_000).toISOString() })
const away = (client: QueryClient) =>
  client.getQueryCache().build(client, { queryKey: LIST }).setState({ status: "error", error: new Error("Failed to fetch"), errorUpdateCount: 1 })

async function alertsPage(t: TestContext, prepare: Prepare, user: object = { role: "admin" }) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => JSON.stringify({ id: "admin-1", email: "office@example.ph", fullName: "Rosa Tamayo", ...user }) },
    configurable: true,
  })
  const { default: SosAlerts } = await import("./sos-alerts")
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })
  prepare(client)
  const page = createElement(Router, { ssrPath: "/sos" }, createElement(SosAlerts))
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, page)),
  ).replace(/&#x27;/g, "'")
  const plain = (markup: string) => markup.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|")
  return { html, text: plain(html), rows: (html.match(/<li.*?<\/li>/gs) ?? []).map(plain) }
}

test("each SOS says who, since when, where in words, and who takes care of it", async (t) => {
  const { html, text, rows } = await alertsPage(t, read(anSos(), takenSos({ id: 6, driver: { ...anSos().driver, name: "Ben Agustin" } })))
  assert.deepEqual(rows, [
    "|Wilma Accad|C-trike CT-122, Luna|Today, 6:05 PM, 2 minutes ago|About 1.8 km southwest of Tumog, Luna|The phone sent this place 20 seconds ago.|Nobody has taken it yet|I take it|Open|",
    "|Ben Agustin|C-trike CT-122, Luna|Today, 6:05 PM, 2 minutes ago|About 1.8 km southwest of Tumog, Luna|The phone sent this place 20 seconds ago.|Rosa Tamayo takes care of it|Open|",
  ])
  assert.match(html, /aria-label="I take it: the SOS from Wilma Accad"/)
  const open = html.match(/<a[^>]*href="\/sos\/6"[^>]*>/g) ?? []
  assert.ok(open.length > 0 && open.every((link) => link.includes('aria-label="Open the SOS from Ben Agustin"')), open.join())
  assert.match(text, /Nobody has taken it yet: 1 · Somebody takes care of it: 1/)
  assert.match(html, /href="https:\/\/www\.openstreetmap\.org\/copyright"/)
  assert.doesNotMatch(text, /cknowledge|esolve|stale|feed/i)
})

test("old, unknown and missing places have their own sentence", async (t) => {
  const { rows, html } = await alertsPage(
    t,
    read(
      anSos({ id: 1, latestLocation: aPlace({ near: null, ageSeconds: 7_200, stale: true }) }),
      anSos({ id: 2, latestLocation: null }),
      fromOlderServer(anSos({ id: 3 })),
    ),
  )
  assert.match(rows[0]!, /\|No known place is near\.\|18\.30980, 121\.36600\|This place is old: the phone sent it 2 hours ago\.\|/)
  assert.match(rows[1]!, /\|The phone has not sent a place\.\|/)
  assert.match(rows[2]!, /\|No known place is near\.\|18\.30980, 121\.36600\|The phone sent this place 20 seconds ago\.\|/)
  assert.doesNotMatch(rows.join(), /undefined|null|NaN/)
  assert.doesNotMatch(html, /openstreetmap/, "none of our place names is shown")
})

test("nobody needs help: the page says so only when the server has said it", async (t) => {
  assert.match((await alertsPage(t, read())).text, /\|No open SOS\|/)

  const old = await alertsPage(t, (client) => {
    read()(client)
    away(client)
  })
  assert.match(old.text, /\|This page can't reach the server\. What you see is from 6:07 PM\. It tries again by itself\.\|/)
  assert.match(old.text, /There was no open SOS at 6:07 PM\. A newer one would not be shown here\./)

  const never = await alertsPage(t, away)
  assert.doesNotMatch(never.text, /No open SOS|There was no open SOS/)
  assert.match(never.text, /\|The SOS could not be loaded\|/)
  assert.equal(never.html.split('role="alert"').length - 1, 1, "it is read out once")

  t.after(() => onlineManager.setOnline(true))
  onlineManager.setOnline(false)
  assert.match((await alertsPage(t, () => {})).text, /\|The SOS could not be loaded\|/, "without internet nothing is sent, and no error comes")
})

test("below the list every admin can try whether the e-mail arrives", async (t) => {
  for (const user of [{ role: "admin" }, { role: "municipal_admin", municipality: "Luna" }]) {
    const { text } = await alertsPage(t, read(anSos()), user)
    assert.ok(text.indexOf("|Send me a test|") > text.indexOf("|Wilma Accad|"))
    assert.equal(text.includes("|SOS history|"), user.role === "admin")
  }
})
