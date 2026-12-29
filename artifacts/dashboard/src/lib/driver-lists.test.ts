import assert from "node:assert/strict"
import test from "node:test"
import { QueryClient } from "@tanstack/react-query"
import { getGetAdminDriverQueryKey, getListDriverApplicationsQueryKey } from "@workspace/api-client-react"
import { showDriverChange } from "./driver-lists"

const LIVE = ["admin-drivers-live"]
const APPLICATIONS = getListDriverApplicationsQueryKey()
const wilma = { userId: "d1", fullName: "Wilma Accad", municipality: "Luna", serviceClass: "ctrike", approvalStatus: "approved" }
const joel = { ...wilma, userId: "d2", fullName: "Joel Malana" }

test("a saved change stands in every list at once, only at this driver, and the lists stay as old as they are", () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  const updatedAt = Date.parse("2026-12-28T10:00:00Z")
  client.setQueryData(LIVE, { drivers: [joel, wilma], generatedAt: "then" }, { updatedAt })
  client.setQueryData(APPLICATIONS, { applications: [wilma, joel], counts: { approved: 2 } }, { updatedAt })
  client.setQueryData(getGetAdminDriverQueryKey("d1"), { driver: wilma, trips: [] }, { updatedAt })

  showDriverChange(client, "d1", { municipality: "Flora" })
  const inFlora = { ...wilma, municipality: "Flora" }
  assert.deepEqual(client.getQueryData(LIVE), { drivers: [joel, inFlora], generatedAt: "then" })
  assert.deepEqual(client.getQueryData(APPLICATIONS), { applications: [inFlora, joel], counts: { approved: 2 } })
  assert.deepEqual(client.getQueryData(getGetAdminDriverQueryKey("d1")), { driver: inFlora, trips: [] })
  for (const key of [LIVE, APPLICATIONS, getGetAdminDriverQueryKey("d1")]) assert.equal(client.getQueryState(key)?.dataUpdatedAt, updatedAt)
})

test("a list that nobody has opened yet is not made up", () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  showDriverChange(client, "d1", { serviceClass: "etrike" })
  assert.deepEqual([LIVE, APPLICATIONS, getGetAdminDriverQueryKey("d1")].map((key) => client.getQueryData(key)), [undefined, undefined, undefined])
})
