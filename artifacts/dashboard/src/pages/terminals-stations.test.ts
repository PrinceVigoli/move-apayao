import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NewButton } from "../components/new-button"
import { PageHeader } from "../components/page-header"
import { EmptyState } from "../components/query-state"
import { Dialog } from "../components/ui/dialog"

type Event = { target: { value: string } }
const pages = [
  ["terminal", () => import("./terminals")],
  ["station", () => import("./charging-stations")],
] as const

const luna = { id: 7, name: "Luna Public Market", lat: 18.3357, lon: 121.3746, radiusM: 80, status: "open", notes: null, waitingCount: 0, waitingByClass: {}, serves: ["ctrike"], isActive: true, updatedAt: "2026-12-28T02:00:00Z" }

for (const [noun, load] of pages) {
  test(`a new ${noun} is saved, but the answer gets lost: the page does not invite to make a second one`, async (t) => {
    const saved: { name: string }[] = []
    let read = 0
    let known: object[] = []
    let line: Promise<void> | null = null
    let answer = (): Response => { throw new TypeError("Failed to fetch") }
    // The clock of the computer is an hour fast. While the answer gets lost, Windows puts it right.
    let fast = 3_600_000
    const { now } = Date
    t.mock.method(Date, "now", () => now() + fast)
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
      if (init.method === "POST" || init.method === "PUT" || init.method === "PATCH") {
        saved.push(JSON.parse(String(init.body)))
        return answer()
      }
      if (url.includes("stats")) return Response.json({ days: 7, today: "2026-12-28", daily: [] })
      read++
      await line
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
    const saveButton = () => parts().filter((el) => el.props.onClick !== undefined && textOf(el).includes(`Add ${noun}`)).at(-1)!
    const save = async () => {
      assert.equal(saveButton().props.disabled, false)
      await press(saveButton())
    }
    const trouble = () => parts().filter((el) => el.props.role === "alert").map((el) => textOf(el)).join()
    const typed = () => ["name", "lat", "lon", "notes"].map((field) => parts().find((el) => el.props.id === `${noun}-${field}`)!.props.value)
    const newButton = () => parts().find((el) => el.type === PageHeader)!.props.actions as ReturnType<typeof parts>[number]
    const open = () => press(newButton())
    const close = () => act(async () => (parts().find((el) => el.type === Dialog)!.props.onOpenChange as (open: boolean) => void)(false))
    /** Closes the window and opens it again. */
    const openAgain = async () => {
      await close()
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
    assert.equal(saveButton().props.disabled, true, "nobody presses again before the look in the list")
    await type(`${noun}-notes`, "Beside the church")
    for (const time of ["it is not in the list, and nobody types it twice", "also after a second look"]) {
      await openAgain()
      assert.deepEqual([typed(), trouble()], [["Luna Public Market", "18.3357", "121.3746", "Beside the church"], ""], time)
    }
    // Meanwhile another one is changed.
    known = [{ ...luna, id: 6, name: "Flora Plaza" }]
    await act(async () => void client.invalidateQueries())
    await settle()
    await close()
    await press(parts().find((el) => el.props.onClick !== undefined && textOf(el).trim() === "Edit")!)
    assert.equal(typed()[0], "Flora Plaza")
    await openAgain()
    assert.equal(typed()[0], "Luna Public Market")

    // This time the server saved it, and the list shows it.
    await fill()
    await save()
    known = [luna]
    await act(async () => void client.invalidateQueries())
    await settle()
    await openAgain()
    assert.deepEqual(typed(), ["", "", "", ""], "the next one starts empty")

    // The list takes long: until it is here nobody can see whether the new one was saved.
    known = []
    await act(async () => void client.invalidateQueries())
    await settle()
    await fill()
    let arrive = () => {}
    line = new Promise((resolve) => (arrive = resolve))
    await save()
    await close()
    const waits = (button: unknown) => {
      const { type, props } = button as ReturnType<typeof newButton>
      assert.equal(type, NewButton)
      return props.waits
    }
    assert.equal(waits(newButton()), true)
    assert.equal(waits(parts().find((el) => el.type === EmptyState && el.props.action !== undefined)!.props.action), true, "also the one in the empty list")
    fast = 0
    known = [luna]
    arrive()
    line = null
    await settle()
    assert.equal(waits(newButton()), false, "the list shows it")
    // The next round of the list is no reason to wait.
    line = new Promise((resolve) => (arrive = resolve))
    await act(async () => void client.invalidateQueries())
    assert.equal(waits(newButton()), false)
    arrive()
    line = null
    await settle()
    await open()
    assert.deepEqual(typed(), ["", "", "", ""])

    // The list can't be read at all: it still can't show whether the new one was saved.
    known = []
    await act(async () => void client.invalidateQueries())
    await settle()
    await fill()
    line = Promise.reject(new TypeError("Failed to fetch"))
    line.catch(() => {})
    await save()
    await close()
    assert.equal(waits(newButton()), true)
    line = null
    await act(async () => void client.invalidateQueries())
    await settle()
    assert.equal(waits(newButton()), false)

    // It was not saved. Now it works, and what was typed for it is used up.
    await open()
    assert.equal(typed()[0], "Luna Public Market")
    answer = () => Response.json(luna)
    await save()
    await open()
    assert.deepEqual(typed(), ["", "", "", ""])

    // A refusal is no riddle: nothing was saved.
    await fill()
    answer = () => Response.json({ error: "The pin is outside Apayao." }, { status: 400 })
    await save()
    assert.equal(trouble(), "The pin is outside Apayao.")
  })
}
