import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { getGetActiveFarePolicyQueryKey, type FarePolicy } from "@workspace/api-client-react"

const FARES = getGetActiveFarePolicyQueryKey()
const policy: FarePolicy = {
  id: 6, name: "December fares", baseFare: 55, perKmFare: 9.5, minimumFare: 60, extraPassengerFare: 15,
  isActive: true, createdBy: "a1", createdAt: "2026-12-28T10:05:00.000Z",
}
const loaded = (client: QueryClient, over: Partial<FarePolicy> = {}) => client.setQueryData(FARES, { policy: { ...policy, ...over } })
const failing = { status: "error", error: new Error("Failed to fetch") } as const

async function farePage(prepare: (client: QueryClient) => void) {
  const { default: FarePolicyPage } = await import("./fare-policy")
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false, staleTime: Infinity } } })
  prepare(client)
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(FarePolicyPage)))
  const save = html.match(/<button[^>]*type="submit"[^>]*>/)?.[0]
  return { html, text: html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|"), save, canSave: save !== undefined && !/ disabled=""/.test(save) }
}

test("the fares of today are in the form, and they can be changed", async () => {
  const { html, text, canSave } = await farePage((client) => loaded(client))
  assert.deepEqual([...html.matchAll(/<input[^>]*value="([^"]*)"/g)].map(([, value]) => value), ["December fares", "55", "9.5", "60", "15"])
  assert.match(text, /In use since 28 Dec 2026, 6:05 PM/)
  assert.equal(canSave, true)
})

test("fares that nobody has saved yet are loaded fares too", async () => {
  const { text, canSave } = await farePage((client) => loaded(client, { id: null, createdAt: null }))
  assert.match(text, /No fares saved yet/)
  assert.equal(canSave, true)
})

test("without the fares of today there is no form that could overwrite them, and the page says why", async (t) => {
  const failed = await farePage((client) => client.getQueryCache().build(client, { queryKey: FARES }).setState(failing))
  t.after(() => onlineManager.setOnline(true))
  onlineManager.setOnline(false)
  // Without internet the browser sends nothing: no answer and no error either.
  const offline = await farePage(() => {})
  for (const { html, text, save } of [failed, offline]) {
    assert.match(text, /\|The fares of today could not be loaded\|/)
    assert.match(text, /Nothing can be saved before they are here/)
    assert.match(text, /\|Try again\|/)
    assert.equal(save, undefined)
    assert.doesNotMatch(html, /<input|₱/, "no amounts that look like the fares of today")
  }
})

test("while they load nothing can be saved either", async () => {
  const { html, text, save } = await farePage(() => {})
  assert.match(text, /The fares of today are loading\. Nothing can be saved yet\./)
  assert.equal(save, undefined)
  assert.doesNotMatch(html, /<input|₱/)
})

test("when the newest try fails the form stays, but nothing can be saved until the server answers", async () => {
  const { html, text, save, canSave } = await farePage((client) => {
    loaded(client)
    client.getQueryCache().find({ queryKey: FARES })!.setState(failing)
  })
  assert.match(html, /<input[^>]*value="55"/)
  assert.ok(save)
  assert.equal(canSave, false)
  assert.match(text, /\|The fares of today could not be loaded again\|/)
  assert.match(text, /\|Try again\|/)
  assert.match(save, /aria-describedby="save-hint"/, "the reason belongs to the button")
  assert.match(html, /id="save-hint"[^>]*>Nothing can be saved before the server answers again\.</)
})
