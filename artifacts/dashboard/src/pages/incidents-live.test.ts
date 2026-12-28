import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

test("'Mark as reviewing': after a lost answer the message does not say the opposite of the list behind it", async (t) => {
  const user = { id: "a1", email: "office@example.ph", role: "admin" }
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => JSON.stringify(user), setItem() {}, removeItem() {} } })
  let report = { id: 12, reporterId: "r1", type: "accident", lat: 18.3, lon: 121.4, severity: "low", status: "open", createdAt: "2026-12-28T10:05:00.000Z" }
  let answer = (): Response => { throw new TypeError("Failed to fetch") }
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (url.includes("/auth/refresh")) return Response.json({ accessToken: "token", expiresIn: 900 })
    if (url.includes("/auth/")) return Response.json({ user })
    if (init.method === "PATCH") return answer()
    return Response.json({ reports: [report], limit: 50, offset: 0 })
  })
  const { default: Incidents } = await import("./incidents")
  const { AuthProvider } = await import("../lib/auth-context")
  const { useToast } = await import("../hooks/use-toast")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const page = await run(
    () => Incidents(),
    (node) => createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(Router, { hook: () => ["/incidents", () => {}], searchHook: () => "" }, node))),
  )
  const messages = await run(() => {
    const [message] = useToast().toasts
    return `${message?.title}: ${message?.description}`
  })
  t.after(async () => {
    for (const end of [messages.end, page.end]) await end()
    client.clear()
  })
  const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  const row = () => elementsIn(page.tree()).find((el) => el.props.onReview !== undefined)!.props
  await settle()
  const review = async () => {
    await act(async () => (row().onReview as () => void)())
    await settle()
  }
  answer = () => {
    report = { ...report, status: "reviewing" }
    throw new TypeError("Failed to fetch")
  }
  await review()
  assert.equal((row().report as typeof report).status, "reviewing")
  assert.equal(messages.tree(), "It is not sure that Accident #12 was changed: The server did not answer. Check your connection and try again.")
  answer = () => Response.json({ error: "This report is closed." }, { status: 409 })
  await review()
  assert.equal(messages.tree(), "Accident #12 was not changed: This report is closed.")
})
