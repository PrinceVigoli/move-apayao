import assert from "node:assert/strict"
import test from "node:test"
import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { changeLoaded, readAgain } from "./change-loaded"

const upper = (names: string[]) => names.map((name) => name.toUpperCase())

test("a saved change stands in every loaded list, and the lists stay as old and as uncertain as they are", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const updatedAt = Date.parse("2026-12-28T10:00:00Z")
  client.setQueryData(["users", 0], ["ana"], { updatedAt })
  client.setQueryData(["users", 1], ["rosa"], { updatedAt })
  client.setQueryData(["drivers"], ["joel"], { updatedAt })
  // The newest reading of one list did not work.
  await client.fetchQuery({ queryKey: ["users", 1], queryFn: () => Promise.reject(new TypeError("Failed to fetch")) }).catch(() => {})

  changeLoaded(client, { queryKey: ["users"] }, upper)
  assert.deepEqual([["users", 0], ["users", 1], ["drivers"]].map((key) => client.getQueryData(key)), [["ANA"], ["ROSA"], ["joel"]])
  const state = (key: unknown[]) => {
    const { dataUpdatedAt, status, error } = client.getQueryState(key)!
    return [dataUpdatedAt, status, error?.message]
  }
  assert.deepEqual(state(["users", 0]), [updatedAt, "success", undefined])
  assert.deepEqual(state(["users", 1]), [updatedAt, "error", "Failed to fetch"])
})

test("what the change leaves as it is stays the same object, or a map would fit its line again", () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  const road = () => ({ stops: [{ name: "Pudtol Market", lat: 18.2 }], confirmed: false })
  client.setQueryData(["road"], road())
  const before = client.getQueryData<ReturnType<typeof road>>(["road"])!
  changeLoaded(client, { queryKey: ["road"] }, () => ({ ...road(), confirmed: true }))
  const after = client.getQueryData<ReturnType<typeof road>>(["road"])!
  assert.deepEqual(after, { ...road(), confirmed: true })
  assert.equal(after.stops, before.stops)
})

test("a change that does not fit a list leaves it alone", () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  client.setQueryData(["users"], ["ana"])
  changeLoaded(client, { queryKey: ["users"] }, () => undefined)
  assert.deepEqual(client.getQueryData(["users"]), ["ana"])
})

test("reading again does not wait for a first reading that is from before", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const readings: ((names: string[]) => void)[] = []
  const queryFn = () => new Promise<string[]>((resolve) => readings.push(resolve))
  t.after(new QueryObserver(client, { queryKey: ["users"], queryFn }).subscribe(() => {}))
  readAgain(client, { queryKey: ["users"] })
  assert.equal(readings.length, 2)
  readings[0]!(["ana"])
  await new Promise(setImmediate)
  assert.equal(client.getQueryData(["users"]), undefined)
  readings[1]!(["ana", "rosa"])
  await new Promise(setImmediate)
  assert.deepEqual(client.getQueryData(["users"]), ["ana", "rosa"])
})

test("a list that nobody has opened yet is not made up", () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  changeLoaded(client, { queryKey: ["users"] }, upper)
  assert.equal(client.getQueryState(["users"]), undefined)
})
