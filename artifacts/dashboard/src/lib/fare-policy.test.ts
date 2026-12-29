import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { MutationObserver, QueryClient, QueryObserver, onlineManager } from "@tanstack/react-query"
import {
  getGetActiveFarePolicyQueryKey,
  getGetActiveFarePolicyQueryOptions,
  type FarePolicy,
} from "@workspace/api-client-react"
import { FARE_KEYS, faresToSave, formFromPolicy, saveFares } from "./fare-policy"

const today: FarePolicy = {
  id: 6, name: "December fares", baseFare: 55, perKmFare: 9.5, minimumFare: 60, extraPassengerFare: 15,
  isActive: true, createdBy: "a1", createdAt: "2026-12-28T10:05:00.000Z",
}
const form = formFromPolicy(today)

/** A browser that shows the fares of today; `answer` is what the server says to the save. */
function office(t: TestContext, answer: () => Promise<Response>) {
  const asked: { method?: string; body?: unknown }[] = []
  t.mock.method(globalThis, "fetch", (_url: unknown, init: RequestInit = {}) => {
    asked.push({ method: init.method, body: JSON.parse(String(init.body)) })
    return answer()
  })
  const client = new QueryClient()
  client.setQueryData(getGetActiveFarePolicyQueryKey(), { policy: today })
  return { asked, client, save: new MutationObserver(client, saveFares(client)), shown: () => client.getQueryData<{ policy: FarePolicy }>(getGetActiveFarePolicyQueryKey())!.policy }
}

test("an empty field is no amount: it is not saved as 0", () => {
  assert.deepEqual(faresToSave(form), { name: "December fares", baseFare: 55, perKmFare: 9.5, minimumFare: 60, extraPassengerFare: 15 })
  assert.equal(faresToSave({ ...form, extraPassengerFare: "0" })?.extraPassengerFare, 0)
  for (const wrong of ["", "  ", "-1", "ten"]) assert.equal(faresToSave({ ...form, baseFare: wrong }), null, `"${wrong}"`)
  assert.equal(faresToSave({ ...form, name: " " }), null)
  assert.equal(faresToSave({ ...form, name: " New year " })?.name, "New year")
})

test("a name or an amount that the server would refuse is not sent", () => {
  const highest = { name: "NY", baseFare: "10000", perKmFare: "1000", minimumFare: "10000", extraPassengerFare: "1000" }
  assert.deepEqual(faresToSave(highest), { name: "NY", baseFare: 10_000, perKmFare: 1_000, minimumFare: 10_000, extraPassengerFare: 1_000 })
  assert.equal(faresToSave({ ...form, name: " N " }), null, "one letter")
  assert.equal(faresToSave({ ...form, name: "x".repeat(100) })?.name.length, 100)
  assert.equal(faresToSave({ ...form, name: "x".repeat(101) }), null)
  for (const key of FARE_KEYS) assert.equal(faresToSave({ ...form, [key]: `${highest[key]}.01` }), null, key)
})

test("saved fares are the fares of today at once", async (t) => {
  const { asked, save, shown } = office(t, async () => Response.json({ policy: { ...today, id: 7, baseFare: 50 } }))
  await save.mutate(faresToSave({ ...form, baseFare: "50" })!)
  assert.deepEqual([shown().id, shown().baseFare], [7, 50])
  assert.deepEqual(asked, [
    { method: "PUT", body: { name: "December fares", baseFare: 50, perKmFare: 9.5, minimumFare: 60, extraPassengerFare: 15 } },
  ])
})

test("an older answer that arrives after the save does not bring the old fares back", async (t) => {
  const saved = { policy: { ...today, id: 7, baseFare: 50 } }
  let arrive!: (answer: Response) => void
  const reads = [new Promise<Response>((resolve) => (arrive = resolve))]
  t.mock.method(globalThis, "fetch", (_url: unknown, init: RequestInit = {}) =>
    (init.method === "PUT" ? undefined : reads.pop()) ?? Promise.resolve(Response.json(saved)),
  )
  const client = new QueryClient()
  client.setQueryData(getGetActiveFarePolicyQueryKey(), { policy: today })
  const page = new QueryObserver(client, getGetActiveFarePolicyQueryOptions())
  t.after(page.subscribe(() => {}))
  await new MutationObserver(client, saveFares(client)).mutate(faresToSave({ ...form, baseFare: "50" })!)
  arrive(Response.json({ policy: today }))
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(page.getCurrentResult().data?.policy.id, 7)
})

test("a save without internet fails at once instead of changing the fares much later", async (t) => {
  t.after(() => onlineManager.setOnline(true))
  onlineManager.setOnline(false)
  const { save, shown } = office(t, () => Promise.reject(new TypeError("Failed to fetch")))
  await assert.rejects(save.mutate(faresToSave(form)!))
  assert.equal(shown().id, 6)
})

test("after a save without an answer the fares are not trusted: they can be the new ones", async (t) => {
  const { client, save } = office(t, () => Promise.reject(new TypeError("Failed to fetch")))
  await assert.rejects(save.mutate(faresToSave(form)!))
  assert.equal(client.getQueryState(getGetActiveFarePolicyQueryKey())!.isInvalidated, true)
})
