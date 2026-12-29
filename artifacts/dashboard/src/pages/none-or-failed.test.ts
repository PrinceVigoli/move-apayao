import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

const pages = {
  "terminals, for the trip counts": {
    load: () => import("./terminals"),
    fails: "/admin/terminals",
    answers: { "/admin/terminals/stats": { today: "2026-12-28", days: 7, daily: [] } },
    window: null,
    never: "No terminals yet",
    says: "Trip counts could not be loaded",
  },
  "vehicles, for a new tracker": {
    load: () => import("./trackers"),
    fails: "/admin/fleet-vehicles",
    answers: { "/admin/trackers": { trackers: [] }, "/admin/tracker-alerts": { alerts: [] } },
    window: "Register tracker",
    never: "No vehicles without a tracker",
    says: "The vehicles could not be loaded",
  },
  "users, for a new plan": {
    load: () => import("./subscriptions"),
    fails: "/auth/users",
    answers: { "/subscriptions": { subscriptions: [] } },
    window: "New subscription",
    never: "No user matches.",
    says: "The users could not be loaded. The page keeps trying.",
  },
}

for (const [name, { load, fails, answers, window, never, says }] of Object.entries(pages)) {
  test(`a list that did not load is not called empty (${name})`, async (t) => {
    const asked: string[] = []
    t.mock.method(globalThis, "fetch", async (url: string) => {
      const path = new URL(url, "https://x").pathname.replace(/^\/api/, "")
      asked.push(path)
      return path === fails ? Response.json({ error: "Internal server error" }, { status: 500 }) : Response.json((answers as Record<string, unknown>)[path] ?? {})
    })
    const { default: Page } = await load()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
    const page = await run(() => Page(), (node) => createElement(QueryClientProvider, { client }, node))
    t.after(async () => {
      await page.end()
      client.clear()
    })
    const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
    const parts = () => {
      const all = elementsIn(page.tree())
      return [...all, ...all.flatMap((el) => elementsIn(el.props.actions as ReactNode))]
    }
    await settle()
    if (window) {
      await act(async () => (parts().find((el) => el.props.onClick !== undefined && textOf(el).includes(window))!.props.onClick as (event: unknown) => void)({ currentTarget: null }))
      await settle()
    }
    assert.ok(asked.includes(fails), asked.join())
    const words = parts().flatMap((el) => [el.props.title, el.props.placeholder, textOf(el)]).filter((text) => typeof text === "string")
    assert.ok(!words.some((text) => text.includes(never)), never)
    assert.ok(words.some((text) => text.includes(says)), says)
  })
}
