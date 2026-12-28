import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { QueryClient, QueryObserver, type QueryObserverOptions } from "@tanstack/react-query"
import { watchServer, type ServerWatch } from "./server-watch"

let client: QueryClient
let watch: ServerWatch
let accountRead: number
let refused: number
/** What the server does; `null` while it is well. */
let away: (() => Promise<never>) | null
const failure = (status?: number) => async () => {
  throw Object.assign(new Error(`HTTP ${status}`), status === undefined ? {} : { status })
}

beforeEach(() => {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  accountRead = 0
  refused = 0
  away = null
  watch = watchServer(client, {
    readAccount: async () => {
      accountRead++
      return away === null
    },
    refused: () => void refused++,
  })
})
afterEach(() => {
  watch.stop()
  client.clear()
  mock.timers.reset()
})

async function seconds(count: number) {
  for (let i = 0; i < count; i++) {
    mock.timers.tick(1000)
    for (let turn = 0; turn < 3; turn++) await new Promise(setImmediate)
  }
}

/** A list on an open page: how often it was asked for, and what it shows. */
function openList(name: string, options: Partial<QueryObserverOptions> = {}, broken: (() => Promise<never>) | null = null) {
  const list = { asked: 0, broken, state: () => client.getQueryState([name])?.status, close: () => {} }
  const observer = new QueryObserver(client, {
    queryKey: [name],
    queryFn: async () => {
      list.asked++
      if (away) await away()
      if (list.broken) await list.broken()
      return name
    },
    ...options,
  })
  list.close = observer.subscribe(() => {})
  return list
}

test("while the server is away nothing on the page changes; when it is back, every list is read once more", async () => {
  away = failure(502)
  const trips = openList("trips")
  const drivers = openList("drivers")
  await seconds(60)
  assert.deepEqual([trips.asked, drivers.asked], [1, 1])
  assert.ok(accountRead >= 5 && accountRead <= 6, String(accountRead))
  away = null
  await seconds(11)
  assert.deepEqual([trips.state(), drivers.state()], ["success", "success"])
  assert.deepEqual([trips.asked, drivers.asked], [2, 2])
  const before = accountRead
  await seconds(300)
  assert.equal(accountRead, before, "then the server is left alone")
})

test("a break of a few seconds is enough", async () => {
  away = failure()
  const trips = openList("trips")
  await seconds(1)
  away = null
  await seconds(10)
  assert.equal(trips.state(), "success")
})

test("a refusal is not asked again, and neither are readings that the server notes down", async () => {
  const refusals = [openList("other town", {}, failure(403)), openList("gone", {}, failure(404))]
  away = failure(502)
  const wellness = openList("wellness", { refetchOnReconnect: false })
  await seconds(5)
  away = null
  await seconds(600)
  assert.deepEqual([...refusals, wellness].map((list) => list.asked), [1, 1, 1])
})

test("a list that nobody looks at any more is left alone", async () => {
  away = failure(502)
  const trips = openList("trips")
  await seconds(1)
  trips.close()
  away = null
  await seconds(60)
  assert.equal(trips.asked, 1)
})

test("a list that always fails is asked for less and less, and does not slow down the others", async () => {
  const broken = openList("broken", {}, failure(500))
  await seconds(3600)
  assert.ok(broken.asked > 5 && broken.asked < 20, String(broken.asked))
  away = failure(502)
  const trips = openList("trips")
  await seconds(60)
  away = null
  await seconds(11)
  assert.equal(trips.state(), "success")

  broken.broken = null
  await seconds(300)
  assert.equal(broken.state(), "success")
})

test("an account that takes longer to read than the pause does not end the watch", async () => {
  watch.stop()
  let answer: (answered: boolean) => void = () => {}
  let questions = 0
  watch = watchServer(client, {
    readAccount: () => {
      questions++
      return new Promise((resolve) => (answer = resolve))
    },
    refused: () => {},
  })
  void watch.check()
  away = failure(502)
  const trips = openList("trips")
  await seconds(25)
  assert.equal(questions, 1, "one question at a time")
  away = null
  answer(false)
  await seconds(11)
  assert.equal(questions, 2)
  answer(true)
  await seconds(1)
  assert.equal(trips.state(), "success")
})

test("an answer that the person is not signed in is passed on at once", async () => {
  openList("trips", { retry: 1 }, failure(401))
  await seconds(0)
  await new Promise(setImmediate)
  assert.equal(refused, 1)
})

test("after stop() nothing is asked any more", async () => {
  away = failure(502)
  openList("trips")
  await seconds(5)
  watch.stop()
  await seconds(60)
  assert.equal(accountRead, 0)
})
