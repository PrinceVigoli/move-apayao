import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useToast } from "../hooks/use-toast"

test("a new route is saved, but the answer gets lost: a second press would make another one", async (t) => {
  const saved: { name: string }[] = []
  let answer = (): Response => { throw new TypeError("Failed to fetch") }
  let read = 0
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit = {}) => {
    if (init.method === "POST") {
      saved.push(JSON.parse(String(init.body)))
      return answer()
    }
    read++
    return Response.json({ routes: [] })
  })
  const { default: EtrikeRoutes } = await import("./etrike-routes")
  const { EtrikeRouteFields } = await import("../components/etrike-route-panels")
  const { RouteMapPicker } = await import("../components/route-map-picker")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const page = await run(() => EtrikeRoutes(), (node) => createElement(QueryClientProvider, { client }, node))
  const messages = await run(() => useToast().toasts[0]?.title ?? null)
  t.after(async () => {
    for (const end of [messages.end, page.end]) await end()
    client.clear()
  })
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  const parts = () => elementsIn(page.tree())
  await settle()
  const fields = () => parts().find((el) => el.type === EtrikeRouteFields)!.props
  await act(async () => {
    ;(fields().onChange as (field: string, value: string) => void)("name", "Luna Loop")
    ;(fields().onChange as (field: string, value: string) => void)("fare", "15")
    ;(parts().find((el) => el.type === RouteMapPicker)!.props.onChange as (stops: unknown) => void)([
      { name: "Stop 1", lat: 18.31, lon: 121.31 },
      { name: "Stop 2", lat: 18.32, lon: 121.32 },
    ])
  })
  const create = async () => {
    await act(async () => (parts().find((el) => el.type === "form")!.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }))
    await settle()
  }
  const readBefore = read
  await create()
  assert.deepEqual(saved.map(({ name }) => name), ["Luna Loop"], textOf(page.tree()))
  assert.equal(messages.tree(), "It is not sure that this was saved. Look in the list before you press again.")
  assert.ok(read > readBefore, "the list behind the window is read again")
  answer = () => Response.json({ error: "Luna already has a route with this name." }, { status: 409 })
  await create()
  assert.equal(messages.tree(), "Luna already has a route with this name.")
})
