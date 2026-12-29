import assert from "node:assert/strict"
import test from "node:test"
import { QueryClient } from "@tanstack/react-query"
import { changeLoaded } from "./change-loaded"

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

test("a list that nobody has opened yet is not made up", () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  changeLoaded(client, { queryKey: ["users"] }, upper)
  assert.equal(client.getQueryState(["users"]), undefined)
})
