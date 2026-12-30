import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { act, createElement, Fragment, useState } from "react"
import "../test-support/render"
import { mount, tab } from "../test-support/mount"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { WaitsResponse } from "@workspace/api-client-react"
import { loadState } from "./load-state"
import { askWaitsAgain, useWaits, useWaitsFeed, waitsState, WAITS_QUERY } from "./waits-query"

const answer = (count: number): WaitsResponse => ({
  checkedAt: "2026-12-28T06:00:00.000Z",
  municipality: null,
  applications: { count, oldestAt: count ? "2026-12-22T01:00:00.000Z" : null },
  officePhone: { townsWithout: [] },
  emergencyPhones: { missing: [] },
})

let asked = 0
let server: (signal: AbortSignal) => Promise<Response>
let client: QueryClient
let end = async () => {}
/** What a page reads at the moment. */
let seen: ReturnType<typeof useWaits>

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

let goTo: (page: string) => void
function Frame({ may }: { may: boolean }) {
  const [page, setPage] = useState("/")
  goTo = setPage
  useWaitsFeed(may, page)
  return null
}
function Page() {
  seen = useWaits()
  return null
}
async function open(may = true) {
  client = new QueryClient()
  end = await mount(
    createElement(
      QueryClientProvider,
      { client },
      createElement(Fragment, null, createElement(Page), createElement(Frame, { may })),
    ),
  )
  await happens()
}

beforeEach(async () => {
  await import("react-dom/client")
  asked = 0
  server = async () => Response.json(answer(3))
  mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.parse("2026-12-28T06:00:00Z") })
  mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    assert.equal(url, "/api/admin/waits")
    asked++
    return server(init.signal!)
  })
})
afterEach(async () => {
  await end()
  client.clear()
  mock.reset()
  mock.timers.reset()
})

test("the frame asks once a minute, and every page reads the same answer without asking", async () => {
  await open()
  assert.deepEqual([asked, seen.data?.applications?.count, loadState(seen)], [1, 3, "ready"])
  await seconds(59)
  assert.equal(asked, 1)
  server = async () => Response.json(answer(2))
  await seconds(2)
  assert.deepEqual([asked, seen.data?.applications?.count], [2, 2])
})

test("an account that may not see it does not ask, not even when the office comes back to the page", async () => {
  await open(false)
  await seconds(130)
  await happens(() => void tab.dispatchEvent(new Event("focus")))
  await happens(() => goTo("/drivers"))
  assert.equal(asked, 0)
})

test("a page that is opened reads its list now, so the numbers are asked for too when they are older than ten seconds", async () => {
  await open()
  await seconds(9)
  await happens(() => goTo("/drivers"))
  assert.equal(asked, 1)
  await seconds(2)
  server = async () => Response.json(answer(2))
  await happens(() => goTo("/trips"))
  await happens()
  assert.deepEqual([asked, seen.data?.applications?.count], [2, 2])
})

test("after a change the numbers are asked for at once, and an older answer that is still on its way does not count", async () => {
  await open()
  let late: (value: Response) => void = () => {}
  server = () => new Promise((resolve) => (late = resolve))
  await seconds(60)
  assert.equal(asked, 2)
  server = async () => Response.json(answer(2))
  await happens(() => askWaitsAgain(client))
  assert.deepEqual([asked, seen.data?.applications?.count], [3, 2])
  await happens(() => late(Response.json(answer(3))))
  assert.equal(seen.data?.applications?.count, 2)
})

test("a change while the very first question is on its way: its answer can be from before, so it does not count", async () => {
  let first: (value: Response) => void = () => {}
  server = () => new Promise((resolve) => (first = resolve))
  await open()
  server = async () => Response.json(answer(2))
  await happens(() => askWaitsAgain(client))
  await happens(() => first(Response.json(answer(3))))
  assert.deepEqual([asked, seen.data?.applications?.count], [2, 2])
})

test("one lost answer is asked for again at once, and nobody notices", async () => {
  await open()
  let lost = true
  server = async () => {
    if (!lost) return Response.json(answer(2))
    lost = false
    throw new TypeError("Network request failed")
  }
  await seconds(60)
  assert.deepEqual([asked, loadState(seen), seen.data?.applications?.count], [3, "ready", 2])
})

test("no answer within 15 seconds, twice, is no answer: the old numbers stay and are called old", async () => {
  await open()
  server = (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  await seconds(60)
  assert.equal(loadState(seen), "ready")
  await seconds(31)
  assert.deepEqual([loadState(seen), seen.data?.applications?.count], ["old", 3])
  server = async () => Response.json(answer(0))
  await seconds(60)
  assert.deepEqual([loadState(seen), seen.data?.applications?.count], ["ready", 0])
})

test("a server that does not know the question yet is a failure, never an empty list", async () => {
  server = async () => Response.json({ error: "Not found" }, { status: 404 })
  await open()
  assert.deepEqual([loadState(seen), seen.data], ["failed", undefined])
})

test("an answer from last night is old in the morning, although no try has failed", () => {
  const read = { data: answer(0), isError: false, errorUpdateCount: 0, dataUpdatedAt: 1_000_000 }
  assert.equal(waitsState(read, 1_000_000 + 180_000), "ready")
  assert.equal(waitsState(read, 1_000_000 + 180_001), "old")
  assert.equal(waitsState({ ...read, isError: true }, 1_000_000), "old")
  assert.equal(waitsState({ ...read, data: undefined, dataUpdatedAt: 0 }, 1_000_000), "loading")
})

test("everybody asks with the same words, or React Query would mix them", () => {
  assert.deepEqual([WAITS_QUERY.retry, WAITS_QUERY.networkMode], [false, "always"])
})
