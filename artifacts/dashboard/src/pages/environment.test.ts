import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, useState, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getListEnvironmentalFactorSetsQueryKey } from "@workspace/api-client-react"
import { ErrorState } from "../components/query-state"

const sets = {
  today: "2026-12-28",
  currentId: 1,
  sets: [{
    id: 1, effectiveFrom: "2026-01-01", sourceNote: "DOST memo 1", createdAt: "2026-01-01T00:00:00Z", createdByName: "Ana",
    factors: { classes: { ejeep: {}, etrike: {}, ctrike: {} }, fuelEmissionKgPerLitre: {}, gridEmissionKgPerKwh: null },
  }],
}

async function openPage(t: TestContext, prepare: (client: QueryClient) => void) {
  const { default: Environment } = await import("./environment")
  let readings = 0
  const server = { list: null as object | null, saves: null as (() => Response) | null }
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit = {}) => {
    const isReading = (init.method ?? "GET") === "GET"
    if (isReading) readings++
    if (isReading && server.list) return Response.json(server.list)
    if (!isReading && server.saves) return server.saves()
    throw new TypeError("Failed to fetch")
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity }, mutations: { gcTime: Infinity } } })
  prepare(client)
  const page = await run(() => Environment(), (node) => createElement(QueryClientProvider, { client }, node))
  t.after(async () => {
    await page.end()
    client.clear()
  })
  const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  await settle()
  const parts = () => elementsIn(page.tree())
  const form = () => parts().find((el) => typeof el.type === "function" && el.type.name === "AddFactorSet")
  return {
    server,
    /** The form itself, with what stands in its fields. It follows the page like on the screen. */
    openForm: async () => {
      let redraw = () => {}
      const { type } = form()!
      const { key } = form()! as unknown as { key: string | null }
      const window = await run(() => {
        const [, again] = useState(0)
        redraw = () => again((times) => times + 1)
        return (type as (props: unknown) => ReactNode)(form()!.props)
      }, (node) => createElement(QueryClientProvider, { client }, node))
      t.after(window.end)
      const now = () => {
        assert.equal((form() as unknown as { key: string | null }).key, key, "another key would be a new form with nothing in it")
        return elementsIn(window.tree())
      }
      const field = (name: string) => now().find((el) => el.props.name === name || (el.props.id !== undefined && String(el.props.id).endsWith(name)))!.props
      return {
        // The box of a number gives the value itself.
        type: (name: string, value: string) => act(async () => (field(name).onChange as (event: unknown) => void)(/Per/.test(name) ? value : { target: { value } })),
        typed: () => ["effectiveFrom", "gridEmissionKgPerKwh", "sourceNote"].map((name) => field(name).value),
        value: (name: string) => field(name).value,
        save: async () => {
          await act(async () => (now().find((el) => el.type === "form")!.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }))
          await settle()
          await act(async () => redraw())
        },
        follow: () => act(async () => redraw()),
      }
    },
    form: () => form() !== undefined,
    readings: () => readings,
    /** Fills in what a new set needs and saves it. */
    add: async () => {
      const { type, props } = form()!
      const window = await run(() => (type as (props: unknown) => ReactNode)(props), (node) => createElement(QueryClientProvider, { client }, node))
      t.after(window.end)
      const field = (id: string) => elementsIn(window.tree()).find((el) => String(el.props.id).endsWith(id))!.props
      await act(async () => (field("effectiveFrom").onChange as (event: unknown) => void)({ target: { value: "2027-01-01" } }))
      await act(async () => (field("sourceNote").onChange as (event: unknown) => void)({ target: { value: "DOST memo 2 of 2026" } }))
      await act(async () => (elementsIn(window.tree()).find((el) => el.type === "form")!.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }))
      await settle()
    },
    trouble: () => {
      const box = parts().find((el) => el.type === ErrorState)
      return box && [box.props.title, box.props.message]
    },
    readAgain: async () => {
      await act(async () => client.invalidateQueries())
      await settle()
    },
  }
}

test("the connection breaks while somebody types a factor set: the form stays, with a note above it", async (t) => {
  const page = await openPage(t, (client) => client.setQueryData(getListEnvironmentalFactorSetsQueryKey(), sets))
  assert.deepEqual([page.form(), page.trouble()], [true, undefined])
  await page.readAgain()
  assert.equal(page.form(), true, "15 numbers from a memo are not typed twice")
  assert.deepEqual(page.trouble(), ["The factor sets could not be read again", "You see them as they were before. What you typed is still here."])
})

test("a new factor set is saved, but the answer gets lost: the history is read again and shows it", async (t) => {
  const page = await openPage(t, (client) => client.setQueryData(getListEnvironmentalFactorSetsQueryKey(), sets))
  assert.equal(page.readings(), 0)
  await page.add()
  assert.equal(page.readings(), 1)
})

test("factors that were never loaded: nothing can be added, because a new set starts from the real values", async (t) => {
  const page = await openPage(t, () => {})
  assert.equal(page.form(), false)
  assert.equal(page.trouble()?.[0], "The factor sets could not be loaded")
})

/** The sets after another admin added one that is in effect today. */
const newer = {
  today: "2026-12-28",
  currentId: 2,
  sets: [{ ...sets.sets[0]!, id: 2, effectiveFrom: "2026-12-28", sourceNote: "DOST memo 7", factors: { ...sets.sets[0]!.factors, gridEmissionKgPerKwh: 0.75 } }, ...sets.sets],
}

test("another admin saved a set for the same day first: “pick another date” leaves everything that was typed", async (t) => {
  const page = await openPage(t, (client) => client.setQueryData(getListEnvironmentalFactorSetsQueryKey(), sets))
  const form = await page.openForm()
  await form.type("gridEmissionKgPerKwh", "0.71")
  await form.type("sourceNote", "DOST memo 12, page 3")
  page.server.list = newer
  page.server.saves = () => Response.json({ error: "A factor set already takes effect on 2026-12-28." }, { status: 409 })
  await form.save()
  assert.deepEqual(form.typed(), ["2026-12-28", "0.71", "DOST memo 12, page 3"])
  await form.type("effectiveFrom", "2026-12-29")
  assert.deepEqual(form.typed(), ["2026-12-29", "0.71", "DOST memo 12, page 3"])

  // Saved: the next set starts from the values that are in effect.
  page.server.saves = () => Response.json({ set: { ...newer.sets[0], id: 3, effectiveFrom: "2026-12-29" } })
  await form.save()
  assert.deepEqual(form.typed(), ["2026-12-28", "0.75", ""])
})

test("another admin adds a set while somebody types: what was typed stays, and the rest does not go back to the old values", async (t) => {
  const page = await openPage(t, (client) => client.setQueryData(getListEnvironmentalFactorSetsQueryKey(), sets))
  const form = await page.openForm()
  await form.type("sourceNote", "DOST memo 12, page 3")
  await form.type("fuelEmissionKgPerLitre.diesel", "2.7")
  page.server.list = newer
  await page.readAgain()
  await form.follow()
  assert.deepEqual([...form.typed(), form.value("fuelEmissionKgPerLitre.diesel")], ["2026-12-28", "0.75", "DOST memo 12, page 3", "2.7"])
})

test("a set is saved while the list can't be read: the next one starts from the saved values", async (t) => {
  const page = await openPage(t, (client) => client.setQueryData(getListEnvironmentalFactorSetsQueryKey(), sets))
  const form = await page.openForm()
  await form.type("gridEmissionKgPerKwh", "0.71")
  await form.type("sourceNote", "DOST memo 12, page 3")
  const saved = { ...newer.sets[0]!, id: 3, factors: { ...newer.sets[0]!.factors, gridEmissionKgPerKwh: 0.71 } }
  page.server.saves = () => Response.json({ set: saved })
  await form.save()
  assert.deepEqual(form.typed(), ["2026-12-28", "0.71", ""])
  await form.type("effectiveFrom", "2027-01-01")

  // Now the list comes, and the date that was typed meanwhile stays.
  page.server.list = { ...newer, currentId: 3, sets: [saved, ...sets.sets] }
  await page.readAgain()
  await form.follow()
  assert.deepEqual(form.typed(), ["2027-01-01", "0.71", ""])
})

test("another admin adds a set while nobody types: the form starts from the values that are in effect now", async (t) => {
  const page = await openPage(t, (client) => client.setQueryData(getListEnvironmentalFactorSetsQueryKey(), sets))
  const form = await page.openForm()
  assert.deepEqual(form.typed(), ["2026-12-28", "", ""])
  page.server.list = newer
  await page.readAgain()
  await form.follow()
  assert.deepEqual(form.typed(), ["2026-12-28", "0.75", ""])
})
