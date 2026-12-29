import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ComponentType, type ReactElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { PageHeader } from "../components/page-header"
import { CommandItem } from "../components/ui/command"

type Parts = () => ReturnType<typeof elementsIn>
interface Page {
  what: string
  load: () => Promise<{ default: ComponentType }>
  list: RegExp
  /** The answers: the empty list, everything else, the new one. */
  none: unknown
  other?: unknown
  made?: unknown
  send: (parts: Parts) => Promise<void>
  /** The button waits longer (etrike-routes.test.ts). */
  longer?: boolean
}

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

const pages: Page[] = [
  { what: "terminals", load: () => import("./terminals"), list: /\/admin\/terminals$/, none: [], other: { days: 14, today: "2026-12-28", daily: [], terminals: [] }, send: place("terminal") },
  { what: "charging stations", load: () => import("./charging-stations"), list: /\/admin\/charging-stations$/, none: [], send: place("station") },
  {
    what: "plans",
    load: () => import("./subscriptions"),
    list: /\/subscriptions\?/,
    none: { subscriptions: [] },
    other: { users: [{ id: "wilma", fullName: "Wilma Accad", email: "wilma@x.ph" }] },
    send: async (parts) => {
      await act(async () => (parts().find((el) => el.type === CommandItem)!.props.onSelect as () => void)())
      await press(parts, /^Create/)
    },
  },
  {
    what: "e-trike routes",
    load: () => import("./etrike-routes"),
    list: /\/etrike\/routes$/,
    none: { routes: [] },
    made: { id: 8, name: "Luna Loop", fare: 15, municipality: null, description: null, isActive: true, stopsVersion: 1, stopCount: 2, liveVehicleCount: 0, polyline: null, assignments: [], stops: [] },
    longer: true,
    send: async (parts) => {
      const { EtrikeRouteFields } = await import("../components/etrike-route-panels")
      const { RouteMapPicker } = await import("../components/route-map-picker")
      await act(async () => {
        const change = parts().find((el) => el.type === EtrikeRouteFields)!.props.onChange as (field: string, value: string) => void
        change("name", "Luna Loop")
        change("fare", "15")
        const stops = parts().find((el) => el.type === RouteMapPicker)!.props.onChange as (stops: unknown) => void
        stops([{ name: "Stop 1", lat: 18.31, lon: 121.31 }, { name: "Stop 2", lat: 18.32, lon: 121.32 }])
      })
      await act(async () => (parts().find((el) => el.type === "form")!.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }))
    },
  },
]

/** The page is opened on a slow line, and somebody makes a new one before the list is here. */
async function makeOne(t: TestContext, { load, list, none, other = {}, send }: Page, answer: () => Response) {
  const readings: (() => void)[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (init.method === "POST") return answer()
    if (!list.test(url)) return Response.json(other)
    await new Promise<void>((resolve) => readings.push(resolve))
    return Response.json(none)
  })
  const { default: Page } = await load()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const page = await run(Page, (node: ReactNode) => createElement(QueryClientProvider, { client }, node))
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
  assert.equal(readings.length, 2, "the first reading was asked before the new one was saved: the list is read again")
  return {
    waits: () => newButton().props.waits,
    arrives: async (reading: number) => {
      readings[reading]!()
      await settle()
    },
  }
}

for (const page of pages) {
  test(`${page.what}: the answer gets lost, and the first reading of the list does not count`, async (t) => {
    const { waits, arrives } = await makeOne(t, page, () => { throw new TypeError("Failed to fetch") })
    assert.equal(waits(), true)
    await arrives(0)
    assert.equal(waits(), true, "it shows nothing of the new one")
    await arrives(1)
    assert.equal(waits(), page.longer ?? false)
  })

  test(`${page.what}: a new one is saved, and the page does not wait for the first reading of the list`, async (t) => {
    await makeOne(t, page, () => Response.json(page.made ?? {}, { status: 201 }))
  })
}
