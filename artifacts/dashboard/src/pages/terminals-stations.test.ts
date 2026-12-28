import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { PageHeader } from "../components/page-header"

type Event = { target: { value: string } }
const pages = [
  ["terminal", () => import("./terminals")],
  ["station", () => import("./charging-stations")],
] as const

for (const [noun, load] of pages) {
  test(`a new ${noun} is saved, but the answer gets lost: the page does not invite to make a second one`, async (t) => {
    const saved: { name: string }[] = []
    let read = 0
    let answer = (): Response => { throw new TypeError("Failed to fetch") }
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
      if (init.method === "POST" || init.method === "PUT" || init.method === "PATCH") {
        saved.push(JSON.parse(String(init.body)))
        return answer()
      }
      if (url.includes("stats")) return Response.json({ days: 7, today: "2026-12-28", daily: [] })
      read++
      return Response.json([])
    })
    const { default: Page } = await load()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
    const page = await run(() => Page(), (node) => createElement(QueryClientProvider, { client }, node))
    t.after(async () => {
      await page.end()
      client.clear()
    })
    const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
    const parts = () => elementsIn(page.tree())
    const press = async (element: ReturnType<typeof parts>[number]) => {
      await act(async () => (element.props.onClick as () => void)())
      await settle()
    }
    const type = (id: string, value: string) =>
      act(async () => (parts().find((el) => el.props.id === id)!.props.onChange as (event: Event) => void)({ target: { value } }))
    const save = () => press(parts().filter((el) => el.props.onClick !== undefined && textOf(el).includes(`Add ${noun}`)).at(-1)!)
    const trouble = () => parts().filter((el) => el.props.role === "alert").map((el) => textOf(el)).join()
    await settle()
    await press(parts().find((el) => el.type === PageHeader)!.props.actions as ReturnType<typeof parts>[number])
    await type(`${noun}-name`, "Luna Public Market")
    await type(`${noun}-lat`, "18.3357")
    await type(`${noun}-lon`, "121.3746")
    if (noun === "station") {
      const vehicle = parts().find((el) => el.props.onCheckedChange !== undefined && el.props.checked === false)!
      await act(async () => (vehicle.props.onCheckedChange as (checked: boolean) => void)(true))
    }
    const readBefore = read
    await save()
    assert.deepEqual(saved.map(({ name }) => name), ["Luna Public Market"])
    assert.equal(trouble(), `It is not sure that the ${noun} was saved. Close this window and look in the list before you press again.`)
    assert.ok(read > readBefore, "the list behind the window is read again")

    // A refusal is no riddle: nothing was saved.
    answer = () => Response.json({ error: "The pin is outside Apayao." }, { status: 400 })
    await save()
    assert.equal(trouble(), "The pin is outside Apayao.")
  })
}
