import { elementsIn, textOf } from "../test-support/render"
import { pressOn, run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { getAdminListEtrikeRoutesQueryKey, type AdminEtrikeRoute } from "@workspace/api-client-react"
import { useToast } from "../hooks/use-toast"

const driver = (vehicleId: number, driverName: string) => ({ vehicleId, driverName, plateNumber: `ET-0${vehicleId}` })
const routeWith = (...assignments: object[]) =>
  ({ id: 8, name: "Luna Loop", assignments }) as unknown as AdminEtrikeRoute

test("a double click on “Remove” takes one driver off the route, not also the next one, who has come up under the mouse", async (t) => {
  let route = routeWith(driver(1, "Ana Reyes"), driver(2, "Ben Cruz"), driver(3, "Carlo Dizon"))
  const removed: string[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (init.method !== "DELETE") return Response.json({ applications: [] })
    removed.push(url)
    route = routeWith(...route.assignments.slice(1))
    return Response.json({ route })
  })
  let line: Promise<void> | null = null
  const { EtrikeRouteDrivers } = await import("./etrike-route-panels")
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  })
  const page = await run(
    () => {
      const { data } = useQuery({
        queryKey: getAdminListEtrikeRoutesQueryKey(),
        queryFn: async () => {
          await line
          return { routes: [route] }
        },
        initialData: { routes: [route] },
      })
      return EtrikeRouteDrivers({ route: data.routes[0]!, routes: data.routes })
    },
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
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1))
    })
  const list = () => elementsIn(page.tree()).find((el) => el.type === "ul")!
  const names = () =>
    elementsIn(list())
      .filter((el) => el.type === "li")
      .map((el) => textOf(elementsIn(el).find((part) => part.type === "p")!))
  const buttons = () => elementsIn(list()).filter((el) => el.props.onClick !== undefined)
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 650))
  }) // A list that has just come up holds such a press back too.

  let listArrives = () => {}
  line = new Promise((resolve) => (listArrives = resolve))
  const first = performance.now()
  assert.equal(pressOn(list(), 900, 400, first), false)
  await act(async () => (buttons()[0]!.props.onClick as () => void)())
  await settle()
  assert.deepEqual([names()[0], corner.tree()], ["Ana Reyes", "Driver removed: Ana Reyes"])
  assert.deepEqual(
    buttons().map((el) => el.props.disabled),
    [true, true, true],
    "off until the list has been read again: the driver is no longer there",
  )
  await act(async () => listArrives())
  await settle()
  assert.deepEqual(names(), ["Ben Cruz", "Carlo Dizon"])
  assert.deepEqual(
    buttons().map((el) => el.props.disabled),
    [false, false],
  )
  assert.equal(pressOn(list(), 901, 399, first + 250), true, "the second half of the double click")
  assert.deepEqual(removed, ["/api/admin/etrike/routes/8/drivers/1"])
})
