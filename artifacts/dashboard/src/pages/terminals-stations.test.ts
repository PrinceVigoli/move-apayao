import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { PageHeader } from "../components/page-header"
import { Dialog } from "../components/ui/dialog"

type Event = { target: { value: string } }
const pages = [
  ["terminal", () => import("./terminals")],
  ["station", () => import("./charging-stations")],
] as const

for (const [noun, load] of pages) {
  test(`a new ${noun} is saved, but the answer gets lost: the page does not invite to make a second one`, async (t) => {
    const saved: { name: string }[] = []
    let read = 0
    let known: object[] = []
    let answer = (): Response => { throw new TypeError("Failed to fetch") }
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
      if (init.method === "POST" || init.method === "PUT" || init.method === "PATCH") {
        saved.push(JSON.parse(String(init.body)))
        return answer()
      }
      if (url.includes("stats")) return Response.json({ days: 7, today: "2026-12-28", daily: [] })
      read++
      return Response.json(known)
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
    const typed = () => ["name", "lat", "lon"].map((field) => parts().find((el) => el.props.id === `${noun}-${field}`)!.props.value)
    const open = () => press(parts().find((el) => el.type === PageHeader)!.props.actions as ReturnType<typeof parts>[number])
    /** Closes the window and opens it again. */
    const openAgain = async () => {
      await act(async () => (parts().find((el) => el.type === Dialog)!.props.onOpenChange as (open: boolean) => void)(false))
      await open()
    }
    await settle()
    await open()
    const fill = async () => {
      await type(`${noun}-name`, "Luna Public Market")
      await type(`${noun}-lat`, "18.3357")
      await type(`${noun}-lon`, "121.3746")
      if (noun === "station") {
        const vehicle = parts().find((el) => el.props.onCheckedChange !== undefined && el.props.checked === false)!
        await act(async () => (vehicle.props.onCheckedChange as (checked: boolean) => void)(true))
      }
    }
    await fill()
    const readBefore = read
    await save()
    assert.deepEqual(saved.map(({ name }) => name), ["Luna Public Market"])
    assert.equal(trouble(), `It is not sure that the ${noun} was saved. Close this window and look in the list before you press again. What you typed stays.`)
    assert.ok(read > readBefore, "the list behind the window is read again")
    await openAgain()
    assert.deepEqual([typed(), trouble()], [["Luna Public Market", "18.3357", "121.3746"], ""], "it is not in the list, and nobody types it twice")
    await openAgain()
    assert.deepEqual(typed(), ["", "", ""], "closed a second time it is gone, as always")

    // This time the server saved it, and the list shows it.
    await fill()
    await save()
    known = [{ id: 7, name: "Luna Public Market", lat: 18.3357, lon: 121.3746, radiusM: 80, status: "open", notes: null, waitingCount: 0, waitingByClass: {}, serves: [], isActive: true, updatedAt: "2026-12-28T02:00:00Z" }]
    await act(async () => void client.invalidateQueries())
    await settle()
    await openAgain()
    assert.deepEqual(typed(), ["", "", ""], "the next one starts empty")

    // A refusal is no riddle: nothing was saved.
    await fill()
    answer = () => Response.json({ error: "The pin is outside Apayao." }, { status: 400 })
    await save()
    assert.equal(trouble(), "The pin is outside Apayao.")
  })
}
