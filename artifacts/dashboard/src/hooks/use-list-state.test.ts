import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { act, createElement, Fragment, useState } from "react"
import "../test-support/render"
import { mount, page as browser } from "../test-support/mount"
import { QueryClientProvider, useQuery, type QueryClient } from "@tanstack/react-query"
import { newQueryClient } from "../lib/query-client"
import { useWaits, useWaitsFeed } from "../lib/waits-query"
import { useListState } from "./use-list-state"

/** How many reports are open on the server. The list and its number are asked for one by one. */
let open = 0
/** What the server says instead of the number: null when it could not count. */
let number: () => number | null
let listAnswer: () => Promise<Response>
let asked: string[] = []
let client: QueryClient
let end = async () => {}

const rows = async () => Response.json(Array.from({ length: open }, (_, id) => ({ id })))
const waits = () => {
  const count = number()
  return Response.json({
    checkedAt: new Date().toISOString(),
    municipality: null,
    reports: count === null ? null : { count, oldestAt: null, fromPassengers: count, fromDrivers: 0 },
  })
}

async function happens(work: () => void = () => {}) {
  await act(async () => {
    work()
    for (let turn = 0; turn < 6; turn++) {
      await new Promise(setImmediate)
      mock.timers.tick(0)
    }
  })
}
const seconds = async (count: number) => {
  for (let past = 0; past < count; past++) await happens(() => mock.timers.tick(1000))
}

/** What the page says now, and what the menu says beside it. */
let seen: { state: string; rows: number; menu: number | undefined }
let show: (page: string) => void
let view: { counts: boolean; hides: boolean }

function List() {
  const list = useQuery({
    queryKey: ["list"],
    queryFn: async () => {
      const response = await fetch("/api/list")
      if (!response.ok) throw Object.assign(new Error("no"), { status: response.status })
      return (await response.json()) as { id: number }[]
    },
    retry: false,
    refetchInterval: 30_000,
  })
  const all = list.data?.length ?? 0
  const shown = view.hides ? 0 : all
  const state = useListState(list, { part: "reports", counted: view.counts ? all : null, shown })
  seen = { state, rows: shown, menu: useWaits().data?.reports?.count }
  return null
}
function Office() {
  const [page, setPage] = useState("/incidents")
  show = setPage
  useWaitsFeed(true, page)
  return page === "/incidents" ? createElement(List) : null
}
async function openPage() {
  client = newQueryClient()
  end = await mount(
    createElement(QueryClientProvider, { client }, createElement(Fragment, null, createElement(Office))),
  )
  await happens()
}
const says = () => [seen.state, seen.rows, seen.menu]

beforeEach(async () => {
  await import("react-dom/client")
  open = 0
  number = () => open
  listAnswer = rows
  asked = []
  view = { counts: true, hides: false }
  mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.parse("2026-12-28T06:00:00Z") })
  mock.method(globalThis, "fetch", (url: string) => {
    asked.push(url)
    return url === "/api/list" ? listAnswer() : Promise.resolve(waits())
  })
})
afterEach(async () => {
  await end()
  client.clear()
  // A question without an answer ends now. With the real clock its data would stay for five minutes, and the test with it.
  await happens()
  mock.reset()
  mock.timers.reset()
})

/** The list is asked for at 30 and 60 seconds, its number at 60: here only one of them hears of the change. */
async function onlyTheNumberKnows() {
  await openPage()
  await seconds(30)
  // From here on the list is some seconds older than the number.
  await happens(() => void client.refetchQueries({ queryKey: ["list"] }))
  await seconds(29)
  open = 1
}

test("a list that agrees with its number asks nobody, and says what it is", async () => {
  await openPage()
  assert.deepEqual([says(), asked.length], [["ready", 0, 0], 2])
  await seconds(29)
  assert.equal(asked.length, 2)
})

test("the number knows more: an empty list is read again at once, and does not say that nothing waits", async () => {
  await onlyTheNumberKnows()
  let come: (value: Response) => void = () => {}
  listAnswer = () => new Promise((resolve) => (come = resolve))
  await happens(() => void client.refetchQueries({ queryKey: ["/api/admin/waits"] }))
  assert.deepEqual(says(), ["loading", 0, 1])
  const questions = asked.length
  assert.equal(asked.at(-1), "/api/list", "not in half a minute")
  await seconds(10)
  assert.deepEqual([says(), asked.length], [["loading", 0, 1], questions], "asked once")
  await happens(() => come(Response.json([{ id: 1 }])))
  assert.deepEqual(says(), ["ready", 1, 1])
})

test("the number knows more: rows that are there stay where they are", async () => {
  open = 1
  await onlyTheNumberKnows()
  open = 2
  listAnswer = () => new Promise(() => {})
  await happens(() => void client.refetchQueries({ queryKey: ["/api/admin/waits"] }))
  assert.deepEqual(says(), ["ready", 1, 2])
  assert.equal(asked.at(-1), "/api/list")
})

test("the list knows more: its number is asked for at once", async () => {
  open = 1
  await openPage()
  open = 0
  await seconds(30)
  await happens()
  assert.deepEqual(
    [says(), asked.slice(2)],
    [
      ["ready", 0, 0],
      ["/api/list", "/api/admin/waits"],
    ],
  )
})

test("two numbers that never agree do not ask each other for ever", async () => {
  number = () => 1
  await openPage()
  await seconds(5)
  const atFirst = asked.length
  assert.ok(atFirst <= 6, `${atFirst} questions`)
  await seconds(300)
  // By themselves 10 for the list and 5 for the number. Each new number asks for the list once more.
  assert.ok(asked.length - atFirst <= 20, `${asked.length - atFirst} questions in five minutes`)
  await happens()
  assert.equal(seen.state, "ready")
})

test("a number that could not be checked, and a list that does not hold everything, ask nobody", async () => {
  number = () => null
  await openPage()
  await seconds(5)
  assert.deepEqual([says(), asked.length], [["ready", 0, undefined], 2])
  view = { counts: false, hides: true }
  number = () => 7
  await happens(() => void client.refetchQueries({ queryKey: ["/api/admin/waits"] }))
  await seconds(5)
  assert.deepEqual([says(), asked.length], [["ready", 0, 7], 3])
})

test("a filter that hides the rows is no empty list", async () => {
  open = 2
  view = { counts: true, hides: true }
  await openPage()
  assert.deepEqual(says(), ["ready", 0, 2])
})

test("back on the page: an empty list from before is read first, one with rows stays", async () => {
  for (const before of [0, 3]) {
    open = before
    listAnswer = rows
    await openPage()
    await happens(() => show("/"))
    await seconds(120)
    let come: (value: Response) => void = () => {}
    listAnswer = () => new Promise((resolve) => (come = resolve))
    await happens(() => show("/incidents"))
    assert.equal(seen.state, before ? "ready" : "loading")
    await happens(() => come(Response.json([])))
    open = 0
    await happens()
    assert.equal(seen.state, "ready")
    await end()
    client.clear()
  }
})

test("after a night the empty list from yesterday says nothing until it is read again", async () => {
  await openPage()
  browser.visibilityState = "hidden"
  await happens(() => void mock.timers.setTime(Date.parse("2026-12-29T00:00:00Z")))
  browser.visibilityState = "visible"
  let come: (value: Response) => void = () => {}
  listAnswer = () => new Promise((resolve) => (come = resolve))
  await happens(() => void client.refetchQueries({ queryKey: ["list"] }))
  assert.equal(seen.state, "loading")
  await happens(() => come(Response.json([])))
  assert.equal(seen.state, "ready")
})

test("a list that can't be read: next to a number it is not known who waits, without one the old list stands", async () => {
  await openPage()
  listAnswer = async () => new Response("{}", { status: 500 })
  await happens(() => void client.refetchQueries({ queryKey: ["list"] }))
  assert.deepEqual(says(), ["old", 0, 0])
  open = 1
  await happens(() => void client.refetchQueries({ queryKey: ["/api/admin/waits"] }))
  await happens()
  assert.deepEqual(says(), ["failed", 0, 1])
  listAnswer = rows
  await seconds(31)
  assert.deepEqual(says(), ["ready", 1, 1])
})
