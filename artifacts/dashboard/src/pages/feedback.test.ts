import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ErrorState } from "../components/query-state"

test("a new status is saved, but the answer gets lost: the page says so and looks again", async (t) => {
  let answer = (): Response => { throw new TypeError("Failed to fetch") }
  let status = "open"
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit = {}) => {
    if (init.method === "PATCH") {
      status = "resolved"
      return answer()
    }
    const at = "2026-12-28T02:00:00Z"
    return Response.json({ feedback: [{ id: 7, category: "bug", message: "The map is white", status, reporterName: null, reporterEmail: null, platform: "android", appVersion: "1.1.0", createdAt: at, updatedAt: at }] })
  })
  const { default: Feedback } = await import("./feedback")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const page = await run(() => Feedback(), (node) => createElement(QueryClientProvider, { client }, node))
  t.after(async () => {
    await page.end()
    client.clear()
  })
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  const parts = () => elementsIn(page.tree())
  const choice = () => parts().filter((el) => el.props.onValueChange !== undefined).at(-1)!.props
  const trouble = () => parts().filter((el) => el.type === ErrorState).map((el) => `${el.props.title}: ${el.props.message}`).join()
  const change = async (to: string) => {
    await act(async () => (choice().onValueChange as (value: string) => void)(to))
    await settle()
  }
  await settle()
  assert.equal(choice().value, "open")
  await change("resolved")
  assert.equal(trouble(), "It is not sure that the status was changed: The server did not answer. Check your connection and try again.")
  assert.equal(choice().value, "resolved", "the list is read again and shows it")

  answer = () => Response.json({ error: "This feedback was deleted." }, { status: 404 })
  await change("reviewing")
  assert.equal(trouble(), "Status not changed: This feedback was deleted.")
  const chips = parts().flatMap((el) => elementsIn(el.props.actions as ReactNode)).find((el) => el.props.label === "Feedback status")!
  await act(async () => (chips.props.onValueChange as (value: string) => void)("resolved"))
  assert.equal(trouble(), "")
})
