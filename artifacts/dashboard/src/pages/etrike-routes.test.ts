import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NewButton } from "../components/new-button"
import { PageHeader } from "../components/page-header"
import { ErrorState, NotUpToDate } from "../components/query-state"
import { Dialog } from "../components/ui/dialog"

test("a new route is saved, but the answer gets lost: a second press would make another one", async (t) => {
  const saved: { name: string }[] = []
  let answer = (): Response | Promise<Response> => { throw new TypeError("Failed to fetch") }
  let read = 0
  let line: Promise<void> | null = null
  let routes: object[] = []
  const asked = t.mock.fn(() => true)
  // The clock of the computer is an hour fast. While the answer gets lost, Windows puts it right.
  let fast = 3_600_000
  const { now } = Date
  t.mock.method(Date, "now", () => now() + fast)
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  Object.assign(window, { confirm: asked })
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit = {}) => {
    if (init.method === "POST") {
      saved.push(JSON.parse(String(init.body)))
      return answer()
    }
    read++
    await line
    return Response.json({ routes })
  })
  const { default: EtrikeRoutes } = await import("./etrike-routes")
  const { EtrikeRouteFields } = await import("../components/etrike-route-panels")
  const { RouteMapPicker } = await import("../components/route-map-picker")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const page = await run(() => EtrikeRoutes(), (node) => createElement(QueryClientProvider, { client }, node))
  t.after(async () => {
    await page.end()
    client.clear()
  })
  const settle = () => act(async () => {
    for (let i = 0; i < 8; i++) {
      await new Promise(setImmediate)
      t.mock.timers.tick(0)
    }
  })
  const parts = () => elementsIn(page.tree())
  await settle()
  const fields = () => parts().find((el) => el.type === EtrikeRouteFields)!.props
  const map = () => parts().find((el) => el.type === RouteMapPicker)!.props
  const fill = () => act(async () => {
    ;(fields().onChange as (field: string, value: string) => void)("name", "Luna Loop")
    ;(fields().onChange as (field: string, value: string) => void)("fare", "15")
    ;(map().onChange as (stops: unknown) => void)([
      { name: "Stop 1", lat: 18.31, lon: 121.31 },
      { name: "Stop 2", lat: 18.32, lon: 121.32 },
    ])
  })
  /** The name and how many stops are on the map. */
  const typed = () => [(fields().form as { name: string }).name, (map().stops as unknown[]).length]
  const trouble = () => parts().filter((el) => el.type === ErrorState).map((el) => `${el.props.title}: ${el.props.message}`).join()
  const newButton = () => elementsIn(parts().find((el) => el.type === PageHeader)!.props.actions as ReactNode)[0]!
  /** Until the server must have finished with a route whose answer got lost. */
  const untilSure = async () => {
    await act(async () => t.mock.timers.tick(15_000))
    await settle()
  }
  /** Closes the window and opens it again, as soon as the button works. */
  const openAgain = async () => {
    const setOpen = parts().find((el) => el.type === Dialog)!.props.onOpenChange as (open: boolean) => void
    await act(async () => setOpen(false))
    if (newButton().props.waits) await untilSure()
    assert.equal(newButton().props.waits, false)
    await act(async () => (newButton().props.onClick as (event: unknown) => void)({ currentTarget: null }))
  }
  await fill()
  const create = async () => {
    await act(async () => (parts().find((el) => el.type === "form")!.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }))
    await settle()
  }
  const readBefore = read
  await create()
  assert.deepEqual(saved.map(({ name }) => name), ["Luna Loop"], textOf(page.tree()))
  assert.equal(trouble(), "It is not sure that the route was saved: Close this window and look in the list before you press again. What you typed stays.")
  assert.ok(read > readBefore, "the list behind the window is read again")
  await openAgain()
  assert.deepEqual([typed(), trouble()], [["Luna Loop", 2], ""], "it is not in the list, and nobody places its stops twice")
  assert.equal(asked.mock.callCount(), 0, "nothing gets lost, so nothing is asked")
  await openAgain()
  assert.deepEqual([typed(), asked.mock.callCount()], [["", 0], 1], "closed a second time it is gone, after a question")

  // This time the server saved it, and the list shows it.
  await fill()
  await create()
  routes = [{ id: 8, name: "Luna Loop", fare: 15, municipality: null, description: null, isActive: true, stopsVersion: 1, stopCount: 2, liveVehicleCount: 0, polyline: null, assignments: [], stops: [] }]
  await act(async () => void client.invalidateQueries())
  await settle()
  await openAgain()
  assert.deepEqual(typed(), ["", 0], "the next one starts empty")

  // While it is on its way the window stays: a message in a closed one is read by nobody.
  await fill()
  const dialog = () => parts().find((el) => el.type === Dialog)!
  const button = (words: RegExp) => parts().filter((el) => (el.type as { displayName?: string }).displayName === "Button" && words.test(textOf(el).trim())).at(-1)!
  let arrive = () => {}
  const atOnce = answer
  answer = () => new Promise<Response>((resolve) => (arrive = () => resolve(Response.json({}, { status: 502 }))))
  await create()
  await act(async () => (dialog().props.onOpenChange as (open: boolean) => void)(false))
  assert.deepEqual([dialog().props.open, button(/^Cancel/).props.disabled, typed()], [true, true, ["Luna Loop", 2]])
  // Then the list takes long: until it is here nobody can see whether the route was saved.
  let listArrives = () => {}
  line = new Promise((resolve) => (listArrives = resolve))
  await act(async () => arrive())
  await settle()
  await act(async () => (dialog().props.onOpenChange as (open: boolean) => void)(false))
  assert.deepEqual([dialog().props.open, newButton().type, newButton().props.waits], [false, NewButton, true])
  await untilSure()
  assert.equal(newButton().props.waits, true)
  fast = 0
  listArrives()
  line = null
  await settle()
  assert.equal(newButton().props.waits, false)
  answer = atOnce
  await act(async () => (newButton().props.onClick as (event: unknown) => void)({ currentTarget: null }))

  await fill()
  answer = () => Response.json({ error: "Luna already has a route with this name." }, { status: 409 })
  await create()
  assert.equal(trouble(), "The route was not created: Luna already has a route with this name.")
})

test("the server is still asking for the road when the page gives up: nobody makes the route again before it can be in the list", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.parse("2026-12-28T02:00:00Z") })
  const routes: object[] = []
  let read = 0
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit = {}) => {
    if (init.method !== "POST") {
      read++
      return Response.json({ routes: [...routes] })
    }
    // Saved 12 seconds after the page has given up. Its answer reaches nobody.
    setTimeout(() => routes.push({ id: 8, name: "Luna Loop", fare: 15, municipality: null, description: null, isActive: true, stopsVersion: 1, stopCount: 2, liveVehicleCount: 0, polyline: null, assignments: [], stops: [] }), 32_000)
    return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))))
  })
  const { default: EtrikeRoutes } = await import("./etrike-routes")
  const { EtrikeRouteFields } = await import("../components/etrike-route-panels")
  const { RouteMapPicker } = await import("../components/route-map-picker")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const page = await run(() => EtrikeRoutes(), (node) => createElement(QueryClientProvider, { client }, node))
  t.after(async () => {
    await page.end()
    client.clear()
  })
  const parts = () => elementsIn(page.tree())
  const after = (seconds: number) => act(async () => {
    for (let i = 0; i < Math.max(1, seconds); i++) {
      t.mock.timers.tick(seconds && 1_000)
      for (let j = 0; j < 4; j++) {
        await new Promise(setImmediate)
        t.mock.timers.tick(0)
      }
    }
  })
  await after(0)
  await act(async () => {
    const change = parts().find((el) => el.type === EtrikeRouteFields)!.props.onChange as (field: string, value: string) => void
    change("name", "Luna Loop")
    change("fare", "15")
    ;(parts().find((el) => el.type === RouteMapPicker)!.props.onChange as (stops: unknown) => void)([
      { name: "Stop 1", lat: 18.31, lon: 121.31 },
      { name: "Stop 2", lat: 18.32, lon: 121.32 },
    ])
  })
  await act(async () => (parts().find((el) => el.type === "form")!.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }))
  await after(20)
  const names = () => parts().filter((el) => el.type === "h2").map(textOf)
  const waits = () => elementsIn(parts().find((el) => el.type === PageHeader)!.props.actions as ReactNode)[0]!.props.waits
  assert.match(parts().filter((el) => el.type === ErrorState).map((el) => String(el.props.title)).join(), /^It is not sure that the route was saved$/)
  assert.deepEqual([read > 1, names(), waits()], [true, [], true], "the list was read again, and the route is not in it yet")
  await after(14)
  assert.equal(waits(), true)
  await after(2)
  assert.deepEqual([names(), waits()], [["Luna Loop"], false])
})

test("the internet goes away while a route is open: its window says from when it is", async (t) => {
  let away = false
  t.mock.method(globalThis, "fetch", async () => {
    if (away) throw new TypeError("Failed to fetch")
    return Response.json({ routes: [{ id: 8, name: "Luna Loop", fare: 15, municipality: "Luna", description: null, isActive: true, stopsVersion: 1, stopCount: 0, liveVehicleCount: 0, polyline: null, assignments: [], stops: [] }] })
  })
  const { default: EtrikeRoutes } = await import("./etrike-routes")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const page = await run(() => EtrikeRoutes(), (node) => createElement(QueryClientProvider, { client }, node))
  t.after(async () => {
    await page.end()
    client.clear()
  })
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  const parts = () => elementsIn(page.tree())
  await settle()
  await act(async () => (parts().find((el) => el.props["aria-label"] === "Manage: Luna Loop")!.props.onClick as (event: unknown) => void)({ currentTarget: null }))
  away = true
  await act(async () => void client.refetchQueries())
  await settle()
  const window = parts().filter((el) => el.type === Dialog).at(-1)!
  assert.equal(window.props.open, true)
  const lines = elementsIn(window).filter((el) => el.type === NotUpToDate)
  assert.deepEqual(lines.map((el) => elementsIn(NotUpToDate(el.props as never))[0]?.props.title), ["The routes are not up to date"])
})
