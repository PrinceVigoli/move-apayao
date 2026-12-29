import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { CommandItem } from "../components/ui/command"
import { Dialog } from "../components/ui/dialog"
import { PageHeader } from "../components/page-header"
import { ErrorState } from "../components/query-state"

test("a new plan is saved, but the answer gets lost: a second press would end it and make another one", async (t) => {
  const wilma = { id: "wilma", fullName: "Wilma Accad", email: "wilma@x.ph" }
  let answer = (): Response => { throw new TypeError("Failed to fetch") }
  let plans = 0
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (init.method === "POST") return answer()
    if (url.includes("users")) return Response.json({ users: [wilma] })
    plans++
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
  const create = async () => {
    await act(async () => (parts().find((el) => el.type === CommandItem)!.props.onSelect as () => void)())
    await act(async () => (parts().filter((el) => el.props.onClick !== undefined && /^Create/.test(textOf(el))).at(-1)!.props.onClick as () => void)())
    await settle()
  }
  const readBefore = plans
  await create()
  assert.equal(trouble(), "It is not sure that the plan was made: Close this window and look in the list before you press again.")
  assert.ok(plans > readBefore, "the list behind the window is read again")
  answer = () => Response.json({ error: "This account was deleted." }, { status: 409 })
  await create()
  assert.equal(trouble(), "Could not create subscription: This account was deleted.")
  await act(async () => (parts().find((el) => el.type === PageHeader)!.props.actions as { props: { onClick: (event: unknown) => void } }).props.onClick({ currentTarget: null }))
  assert.equal(trouble(), "", "opened again, the window says nothing old")
})
