import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { CommandEmpty, CommandItem } from "../components/ui/command"
import { Dialog } from "../components/ui/dialog"
import { NewButton } from "../components/new-button"
import { PageHeader } from "../components/page-header"
import { ErrorState } from "../components/query-state"

test("a new plan is saved, but the answer gets lost: a second press would end it and make another one", async (t) => {
  const wilma = { id: "wilma", fullName: "Wilma Accad", email: "wilma@x.ph" }
  let answer = (): Response | Promise<Response> => { throw new TypeError("Failed to fetch") }
  let plans = 0
  let line: Promise<void> | null = null
  // The clock of the computer is an hour fast. While the answer gets lost, Windows puts it right.
  let fast = 3_600_000
  const { now } = Date
  t.mock.method(Date, "now", () => now() + fast)
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (init.method === "POST") return answer()
    if (url.includes("users")) return Response.json({ users: [wilma] })
    plans++
    await line
    return Response.json({ subscriptions: [] })
  })
  const { default: Subscriptions } = await import("./subscriptions")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const page = await run(() => Subscriptions(), (node) => createElement(QueryClientProvider, { client }, node))
  t.after(async () => {
    await page.end()
    client.clear()
  })
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  const parts = () => elementsIn(page.tree())
  /** In the window: a message in the corner is gone before somebody looks up. */
  const trouble = () => elementsIn(parts().find((el) => el.type === Dialog)).filter((el) => el.type === ErrorState).map((el) => `${el.props.title}: ${el.props.message}`).join()
  await settle()
  const createButton = () => parts().filter((el) => el.props.onClick !== undefined && /^Create/.test(textOf(el))).at(-1)!.props as { disabled: boolean; onClick: () => void }
  const create = async () => {
    await act(async () => (parts().find((el) => el.type === CommandItem)!.props.onSelect as () => void)())
    assert.equal(createButton().disabled, false)
    await act(async () => createButton().onClick())
    await settle()
  }
  const window = () => parts().find((el) => el.type === Dialog)!.props as { open: boolean; onOpenChange: (open: boolean) => void }
  const newButton = () => parts().find((el) => el.type === PageHeader)!.props.actions as ReactElement<{ waits: boolean; onClick: (event: unknown) => void }>
  const open = () => act(async () => newButton().props.onClick({ currentTarget: null }))
  const readBefore = plans
  await create()
  assert.equal(trouble(), "It is not sure that the plan was made: Close this window and look in the list before you press again.")
  assert.ok(plans > readBefore, "the list behind the window is read again")
  assert.equal(createButton().disabled, true, "nobody presses again before the look in the list")
  await act(async () => window().onOpenChange(false))
  await open()
  answer = () => Response.json({ error: "This account was deleted." }, { status: 409 })
  await create()
  assert.equal(trouble(), "Could not create subscription: This account was deleted.")
  await open()
  assert.equal(trouble(), "", "opened again, the window says nothing old")

  // While it is on its way the window stays: a message in a closed one is read by nobody.
  const cancel = () => parts().find((el) => el.props.onClick !== undefined && textOf(el) === "Cancel")!.props
  let arrive = () => {}
  answer = () => new Promise<Response>((_, reject) => (arrive = () => reject(new TypeError("Failed to fetch"))))
  await create()
  await act(async () => window().onOpenChange(false))
  assert.deepEqual([window().open, cancel().disabled], [true, true])
  // Then the list takes long: until it is here nobody can see whether the plan was made.
  let listArrives = () => {}
  line = new Promise((resolve) => (listArrives = resolve))
  await act(async () => arrive())
  await settle()
  await act(async () => window().onOpenChange(false))
  assert.deepEqual([window().open, newButton().type, newButton().props.waits], [false, NewButton, true])
  fast = 0
  listArrives()
  line = null
  await settle()
  assert.equal(newButton().props.waits, false)
})

test("the list of users says that it is loading, and only after a failure that it could not be loaded", async (t) => {
  let fail = () => {}
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("users")) return new Promise<Response>((_, reject) => (fail = () => reject(new TypeError("Failed to fetch"))))
    return Response.json({ subscriptions: [] })
  })
  const { default: Subscriptions } = await import("./subscriptions")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const page = await run(() => Subscriptions(), (node) => createElement(QueryClientProvider, { client }, node))
  t.after(async () => {
    await page.end()
    client.clear()
  })
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  const words = () => {
    const parts = elementsIn(page.tree())
    return [textOf(parts.find((el) => el.props.id === "user")).trim(), textOf(parts.find((el) => el.type === CommandEmpty)).trim()]
  }
  await settle()
  assert.deepEqual(words(), ["Loading users…", "Loading users…"])
  await act(async () => fail())
  await settle()
  assert.deepEqual(words(), ["Search and select a user…", "The users could not be loaded. The page keeps trying."])
})
