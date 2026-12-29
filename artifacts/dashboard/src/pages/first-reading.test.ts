import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { PageHeader } from "../components/page-header"
import { CommandItem } from "../components/ui/command"

type Parts = () => ReturnType<typeof elementsIn>
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
const press = (parts: Parts, words: RegExp) =>
  act(async () => (parts().filter((el) => el.props.onClick !== undefined && words.test(textOf(el).trim())).at(-1)!.props.onClick as () => void)())

/** Types the name and the place, chooses what else is needed and presses the button. */
const place = (noun: string) => async (parts: Parts) => {
  for (const [field, value] of [["name", "Luna Public Market"], ["lat", "18.3357"], ["lon", "121.3746"]]) {
    const box = parts().find((el) => el.props.id === `${noun}-${field}`)!
    await act(async () => (box.props.onChange as (event: unknown) => void)({ target: { value } }))
  }
  const vehicle = parts().find((el) => el.props.onCheckedChange !== undefined && el.props.checked === false)
  if (noun === "station") await act(async () => (vehicle!.props.onCheckedChange as (checked: boolean) => void)(true))
  await press(parts, new RegExp(`^Add ${noun}`))
}

const wilma = { id: "wilma", fullName: "Wilma Accad", email: "wilma@x.ph" }
const pages = [
  { what: "terminals", load: () => import("./terminals"), list: /\/admin\/terminals$/, none: [], other: { days: 14, today: "2026-12-28", daily: [], terminals: [] }, send: place("terminal") },
  { what: "charging stations", load: () => import("./charging-stations"), list: /\/admin\/charging-stations$/, none: [], other: {}, send: place("station") },
  {
    what: "plans",
    load: () => import("./subscriptions"),
    list: /\/subscriptions\?/,
    none: { subscriptions: [] },
    other: { users: [wilma] },
    send: async (parts: Parts) => {
      await act(async () => (parts().find((el) => el.type === CommandItem)!.props.onSelect as () => void)())
      await press(parts, /^Create/)
    },
  },
]

for (const { what, load, list, none, other, send } of pages) {
  test(`${what}: the first reading of the list was asked before the new one was saved, so it does not count`, async (t) => {
    const readings: (() => void)[] = []
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
      if (init.method === "POST") throw new TypeError("Failed to fetch")
      if (!list.test(url)) return Response.json(other)
      await new Promise<void>((resolve) => readings.push(resolve))
      return Response.json(none)
    })
    const { default: Page } = await load()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
    const page = await run(() => Page(), (node: ReactNode) => createElement(QueryClientProvider, { client }, node))
    t.after(async () => {
      await page.end()
      client.clear()
    })
    const parts = () => elementsIn(page.tree())
    const newButton = () => parts().find((el) => el.type === PageHeader)!.props.actions as ReactElement<{ waits: boolean; onClick: (event: unknown) => void }>
    await settle()
    assert.equal(readings.length, 1, "the page is open, and its list takes long")
    await act(async () => newButton().props.onClick({ currentTarget: null }))
    await send(parts)
    await settle()
    assert.deepEqual([readings.length, newButton().props.waits], [2, true], "the list is read again")
    readings[0]!()
    await settle()
    assert.equal(newButton().props.waits, true, "it shows nothing of the new one")
    readings[1]!()
    await settle()
    assert.equal(newButton().props.waits, false)
  })
}
