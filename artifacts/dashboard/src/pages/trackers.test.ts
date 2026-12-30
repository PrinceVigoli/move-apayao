import { elementsIn, textOf } from "../test-support/render"
import { pressOn, run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { TrackerAlert } from "@workspace/api-client-react"
import { useToast } from "../hooks/use-toast"
import { WAITS_QUERY } from "../lib/waits-query"

const alertOf = (id: number, plateNumber: string, over: Partial<TrackerAlert> = {}): TrackerAlert => ({
  id,
  kind: "power_cut",
  deviceId: `t${id}`,
  vehicleId: `v${id}`,
  externalId: "867 300 042",
  deviceLabel: null,
  plateNumber,
  startedAt: "2026-12-28T02:00:00.000Z",
  endedAt: null,
  acknowledgedAt: null,
  acknowledgedById: null,
  acknowledgedByName: null,
  ...over,
})
/** Until nothing is held back any more because the page has just opened. */
const pageIsOld = () => new Promise((resolve) => setTimeout(resolve, 650))
const TAKEN = "2026-12-28T02:05:00.000Z"

/** The page in front of a server that holds these alerts. */
async function openPage(t: TestContext, alerts: TrackerAlert[]) {
  /** The numbers of the alerts that were acknowledged. */
  const sent: number[] = []
  const server = {
    acknowledge: (): Response => Response.json({ alert: alerts[0] }),
    reading: () => Promise.resolve(),
  }
  let asked = 0
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (init.method && init.method !== "GET") {
      const id = Number(/tracker-alerts\/(\d+)\/acknowledge/.exec(url)![1])
      sent.push(id)
      alerts.find((alert) => alert.id === id)!.acknowledgedAt = TAKEN
      return server.acknowledge()
    }
    if (!url.includes("/tracker-alerts")) return Response.json({ trackers: [] })
    asked++
    await server.reading()
    const waiting = alerts.filter((alert) => !alert.endedAt && !alert.acknowledgedAt)
    return Response.json({ alerts, unacknowledgedOpenCount: waiting.length })
  })
  const { default: Trackers } = await import("./trackers")
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  })
  const page = await run(
    () => Trackers(),
    (node) => createElement(QueryClientProvider, { client }, node),
  )
  const corner = await run(() => {
    const [message] = useToast().toasts
    return message && [message.title, message.description].filter(Boolean).join(": ")
  })
  t.after(async () => {
    for (const end of [corner.end, page.end]) await end()
    client.clear()
  })
  const doing = async (work: () => unknown = () => {}) => {
    await act(async () => void work())
    await act(async () => {
      for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1))
    })
  }
  await doing()
  const { EmptyState, TableSkeletonRows } = await import("../components/query-state")
  const { Table, TableRow } = await import("../components/ui/table")
  const parts = () => elementsIn(page.tree())
  return {
    server,
    sent,
    client,
    /** A press at this place of the list of alerts. Was it held back as the second half of a double click? */
    pressAt: (x: number, y: number, time?: number) =>
      pressOn(parts().find((el) => el.type === Table && el.props.onClickCapture !== undefined)!, x, y, time),
    doing,
    asked: () => asked,
    message: corner.tree,
    text: () => textOf(page.tree()),
    /** The numbers of the alerts, from above. */
    shown: () =>
      parts()
        .filter((el) => el.type === TableRow && el.key !== null)
        .map((el) => Number(el.key)),
    acknowledge: () =>
      doing(
        parts().find((el) => textOf(el) === "Acknowledge" && el.props.onClick !== undefined)!.props
          .onClick as () => void,
      ),
    empty: () =>
      parts()
        .filter((el) => el.type === EmptyState)
        .map((el) => el.props.title),
    isLoading: () => parts().some((el) => el.type === TableSkeletonRows),
  }
}

test("what nobody has acknowledged stands on top, then what somebody takes care of, then what is over", async (t) => {
  const page = await openPage(t, [
    alertOf(1, "ET-01", { startedAt: "2026-12-28T09:00:00.000Z", endedAt: "2026-12-28T09:30:00.000Z" }),
    alertOf(2, "ET-02", { startedAt: "2026-12-28T08:00:00.000Z", acknowledgedAt: TAKEN }),
    alertOf(3, "ET-03", { startedAt: "2026-12-28T06:00:00.000Z" }),
    alertOf(4, "ET-04", { startedAt: "2026-12-28T07:00:00.000Z" }),
  ])
  assert.deepEqual(page.shown(), [4, 3, 2, 1])
})

test("a double click acknowledges one alert, not also the next one, which has come up under the mouse", async (t) => {
  const page = await openPage(t, [
    alertOf(7, "ET-07", { startedAt: "2026-12-28T09:00:00.000Z" }),
    alertOf(5, "ET-05", { startedAt: "2026-12-28T08:00:00.000Z" }),
  ])
  await pageIsOld() // A page that has just opened holds such a press back too.
  const first = performance.now()
  assert.equal(page.pressAt(1257, 354, first), false)
  await page.acknowledge()
  assert.deepEqual([page.shown(), page.message()], [[5, 7], "Alert acknowledged: ET-07"])
  assert.equal(page.pressAt(1258, 353, first + 250), true, "the second half of the double click")
  assert.equal(page.pressAt(1257, 354, performance.now() + 900), false, "a press of its own")
  await page.acknowledge()
  assert.deepEqual(page.sent, [7, 5])
})

test("the menu knows of an alert first: the list is read again at once, and until then it does not say that there is none", async (t) => {
  const alerts: TrackerAlert[] = []
  const page = await openPage(t, alerts)
  assert.deepEqual([page.empty()[0], page.asked()], ["No open alerts", 1])
  alerts.push(alertOf(5, "ET-05"))
  let read = () => {}
  page.server.reading = () => new Promise((resolve) => (read = resolve))
  const answer = { checkedAt: TAKEN, trackers: { count: 1, oldestAt: null } }
  await page.doing(() => page.client.setQueryData(WAITS_QUERY.queryKey, answer, { updatedAt: Date.now() + 1000 }))
  assert.deepEqual([page.empty().includes("No open alerts"), page.isLoading()], [false, true])
  await page.doing(() => read())
  assert.deepEqual([page.shown(), page.asked()], [[5], 2])
})

test("an alert is acknowledged: the list and the number in the menu are asked for again together, whatever the server answers", async (t) => {
  const alert = alertOf(9, "ET-02")
  const page = await openPage(t, [alert])
  for (const [answer, message] of [
    [() => Response.json({ alert }), "Alert acknowledged: ET-02"],
    [
      () => {
        throw new TypeError("Failed to fetch")
      },
      "It is not sure that the alert was acknowledged: The server did not answer. Check your connection and try again.",
    ],
    [
      () => Response.json({ error: "Another admin has acknowledged it." }, { status: 409 }),
      "Alert already handled: Another admin has acknowledged it.",
    ],
  ] as const) {
    page.server.acknowledge = answer
    alert.acknowledgedAt = null
    await page.doing(() => page.client.invalidateQueries())
    page.client.setQueryData(WAITS_QUERY.queryKey, {})
    await page.acknowledge()
    assert.equal(page.message(), message)
    assert.match(page.text(), /Open, being handled/, message)
    assert.equal(page.client.getQueryState(WAITS_QUERY.queryKey)!.isInvalidated, true, message)
  }
})
