import { elementsIn, textOf } from "../test-support/render"
import { mount, pressOn } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement, type ComponentProps, type ReactNode } from "react"
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { getAdminListEtrikeRoutesQueryKey, type AdminEtrikeRoute } from "@workspace/api-client-react"
import { useToast } from "../hooks/use-toast"

const driver = (vehicleId: number, driverName: string) => ({ vehicleId, driverName, plateNumber: `ET-0${vehicleId}` })
const routeWith = (...assignments: object[]) =>
  ({ id: 8, name: "Luna Loop", assignments }) as unknown as AdminEtrikeRoute
async function happens(what: string, check: () => boolean) {
  for (let i = 0; !check(); i++) {
    assert.ok(i < 1000, `never: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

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

  let panel: ReactNode
  let message = ""
  /** Everything that was shown, even for a moment. */
  const drawn: string[] = []
  const list = () => elementsIn(panel).find((el) => el.type === "ul")!
  const buttons = () => elementsIn(list()).filter((el) => el.props.onClick !== undefined)
  const names = () =>
    elementsIn(list())
      .filter((el) => el.type === "li")
      .map((el) => textOf(elementsIn(el).find((part) => part.type === "p")!))
  // As on the page: the list is read above the panel, and each of the two is drawn when its own turn comes.
  function Panel(props: ComponentProps<typeof EtrikeRouteDrivers>) {
    panel = EtrikeRouteDrivers(props)
    drawn.push(
      `${names().join(", ")}: ${buttons()
        .map((el) => (el.props.disabled ? "off" : "on"))
        .join(" ")}`,
    )
    return null
  }
  function Page() {
    const { data } = useQuery({
      queryKey: getAdminListEtrikeRoutesQueryKey(),
      queryFn: async () => {
        await line
        return { routes: [route] }
      },
      initialData: { routes: [route] },
    })
    return createElement(Panel, { route: data.routes[0]!, routes: data.routes })
  }
  function Corner() {
    const [last] = useToast().toasts
    message = last ? `${last.title}: ${last.description}` : ""
    return null
  }
  const end = await mount(createElement(QueryClientProvider, { client }, createElement(Page), createElement(Corner)))
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false }) // From here on it is drawn as in a browser, not all at once.
  t.after(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    await end()
    client.clear()
  })
  await new Promise((resolve) => setTimeout(resolve, 650)) // A list that has just come up holds such a press back too.

  let listArrives = () => {}
  line = new Promise((resolve) => (listArrives = resolve))
  const before = drawn.length
  const first = performance.now()
  assert.equal(pressOn(list(), 900, 400, first), false)
  ;(buttons()[0]!.props.onClick as () => void)()
  await happens("the message", () => message !== "")
  assert.equal(message, "Driver removed: Ana Reyes")
  listArrives()
  await happens("the new list, with its buttons on", () => drawn.at(-1) === "Ben Cruz, Carlo Dizon: on on")
  assert.deepEqual(
    drawn.slice(before).filter((what) => /^Ana.*: .*\bon\b/.test(what)),
    [],
    "she is no longer on the route: her button stays off until the list has been read again",
  )
  assert.equal(pressOn(list(), 901, 399, first + 250), true, "the second half of the double click")
  assert.deepEqual(removed, ["/api/admin/etrike/routes/8/drivers/1"])
})
