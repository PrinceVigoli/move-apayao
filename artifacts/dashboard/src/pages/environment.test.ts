import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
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
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit = {}) => {
    if ((init.method ?? "GET") === "GET") readings++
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
