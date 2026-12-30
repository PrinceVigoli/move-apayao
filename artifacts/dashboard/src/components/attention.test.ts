import "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { act, createElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { AdminSos } from "@workspace/api-client-react"
import { SOS_NOW, anSos, takenSos } from "../test-support/sos"

// React keeps the timers that it finds when it is loaded; the bar's clock keeps the time.
await import("react-dom/client")
const stopTheClock = () => mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: SOS_NOW })
stopTheClock()
const { useSosAttention, useSosFeedOk, useSosList } = await import("./attention")
const { useSosFeed } = await import("./sos-feed")
mock.timers.reset()

let items: AdminSos[]
let server: (signal: AbortSignal) => Response | Promise<Response>
const well = () => Response.json({ items, serverTime: new Date().toISOString() })
const lost = () => {
  throw new TypeError("Failed to fetch")
}
const never = (signal: AbortSignal) =>
  new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))

let client: QueryClient
let end = async () => {}
/** What a page reads at the moment, from the list that only the red bar asks for. */
let seen: { sos: ReturnType<typeof useSosAttention>; state: string; ok: boolean }
/** The bar on top of every page. */
function Bar() {
  useSosFeed({ drive: true })
  return null
}

async function happens(work: () => void = () => {}) {
  await act(async () => {
    work()
    for (let turn = 0; turn < 4; turn++) {
      await new Promise(setImmediate)
      mock.timers.tick(0)
    }
  })
}
const seconds = async (count: number) => {
  for (let past = 0; past < count; past++) await happens(() => mock.timers.tick(1000))
}
async function open() {
  client = new QueryClient()
  const page = await run(
    () => {
      seen = { sos: useSosAttention(), state: useSosList().state, ok: useSosFeedOk() }
      return null
    },
    (node) => createElement(QueryClientProvider, { client }, node, createElement(Bar)),
  )
  end = page.end
  await happens()
}

beforeEach(() => {
  stopTheClock()
  items = []
  server = well
  mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => server(init.signal!))
})
afterEach(async () => {
  await end()
  client.clear()
  mock.reset()
  mock.timers.reset()
})

test("how many SOS wait, and how many somebody takes care of", async () => {
  items = [anSos({ id: 9 }), takenSos({ id: 8 }), takenSos({ id: 7 })]
  await open()
  assert.deepEqual(seen, { sos: { open: 1, handling: 2, loaded: true }, state: "ready", ok: true })
})

test("until the first answer nothing is known; when none has come for 30 seconds, the list could not be checked", async () => {
  server = never
  await open()
  assert.deepEqual(seen, { sos: { open: 0, handling: 0, loaded: false }, state: "loading", ok: true })
  await seconds(29)
  assert.equal(seen.state, "loading")
  await seconds(2)
  assert.deepEqual([seen.state, seen.ok], ["failed", false])
})

test("the first question got no answer: the next try does not take the news away before there is one", async () => {
  server = lost
  await open()
  assert.deepEqual([seen.state, seen.ok], ["failed", false])
  server = never
  await seconds(12)
  assert.equal(client.isFetching(), 1)
  assert.deepEqual([seen.state, seen.ok], ["failed", false])
  server = well
  await seconds(30)
  assert.deepEqual([seen.state, seen.ok], ["ready", true])
})

test("a list is old as soon as a try has failed, and after 30 seconds also without that", async () => {
  items = [anSos()]
  await open()
  server = lost
  await seconds(10)
  assert.deepEqual([seen.state, seen.ok, seen.sos.open], ["old", false, 1], "the SOS stays")

  server = well
  await seconds(10)
  assert.equal(seen.state, "ready")
  server = never
  await seconds(30)
  assert.equal(seen.state, "ready")
  await seconds(1)
  assert.deepEqual([seen.state, seen.ok], ["old", false])
})
