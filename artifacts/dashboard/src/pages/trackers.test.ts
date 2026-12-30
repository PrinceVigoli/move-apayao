import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useToast } from "../hooks/use-toast"
import { WAITS_QUERY } from "../lib/waits-query"

test("an alert is acknowledged: the list and the number in the menu are asked for again together, whatever the server answers", async (t) => {
  const alert = {
    id: 9,
    kind: "power_cut",
    deviceId: "t2",
    vehicleId: "v2",
    externalId: "867 300 042",
    deviceLabel: "E-trike 2",
    plateNumber: "ET-02",
    startedAt: "2026-12-28T02:00:00.000Z",
    endedAt: null,
    acknowledgedAt: null as string | null,
    acknowledgedById: null,
    acknowledgedByName: null,
  }
  let answer = (): Response => Response.json({ alert })
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (!init.method || init.method === "GET")
      return Response.json(url.includes("/tracker-alerts") ? { alerts: [alert] } : { trackers: [] })
    alert.acknowledgedAt = "2026-12-28T02:05:00.000Z"
    return answer()
  })
  const { default: Trackers } = await import("./trackers")
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  })
  const page = await run(
    () => Trackers(),
    (node) => createElement(QueryClientProvider, { client }, node),
  )
  const corner = await run(() => useToast().toasts[0]?.title)
  t.after(async () => {
    for (const end of [corner.end, page.end]) await end()
    client.clear()
  })
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1))
    })
  await settle()

  for (const [server, message] of [
    [() => Response.json({ alert }), "Alert acknowledged"],
    [
      () => {
        throw new TypeError("Failed to fetch")
      },
      "It is not sure that the alert was acknowledged",
    ],
    [() => Response.json({ error: "Another admin has acknowledged it." }, { status: 409 }), "Alert already handled"],
  ] as const) {
    answer = server
    alert.acknowledgedAt = null
    await act(async () => void client.invalidateQueries())
    await settle()
    client.setQueryData(WAITS_QUERY.queryKey, {})
    const button = elementsIn(page.tree()).find((el) => textOf(el) === "Acknowledge" && el.props.onClick !== undefined)!
    await act(async () => (button.props.onClick as () => void)())
    await settle()
    assert.equal(corner.tree(), message)
    assert.match(textOf(page.tree()), /Open, being handled/, message)
    assert.equal(client.getQueryState(WAITS_QUERY.queryKey)!.isInvalidated, true, message)
  }
})
