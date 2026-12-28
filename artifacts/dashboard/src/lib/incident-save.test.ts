import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { MutationObserver, QueryClient, onlineManager } from "@tanstack/react-query"
import { getListIncidentsQueryKey, type IncidentReport, type ListIncidentsResponse } from "@workspace/api-client-react"
import { saveStatus } from "./incident-save"

const report = (id: number, status: IncidentReport["status"]): IncidentReport => ({
  id, reporterId: "r1", type: "flood", lat: 18.3, lon: 121.4, severity: "low", status, createdAt: "2026-12-28T10:05:00.000Z",
})
const all = getListIncidentsQueryKey({ limit: 50, offset: 0 })
const floods = getListIncidentsQueryKey({ limit: 50, offset: 0, type: "flood" })

/** A browser with two lists open; `answer` is what the server says to the change. */
function office(t: TestContext, answer: () => Promise<Response>) {
  const asked: unknown[] = []
  t.mock.method(globalThis, "fetch", (_url: unknown, init: RequestInit = {}) => {
    asked.push(JSON.parse(String(init.body)))
    return answer()
  })
  const client = new QueryClient()
  for (const key of [all, floods]) client.setQueryData(key, { reports: [report(1, "open"), report(2, "open")], limit: 50, offset: 0 })
  const shown = (key: readonly unknown[]) => client.getQueryData<ListIncidentsResponse>(key)!.reports.map(({ status }) => status)
  return { asked, client, shown, save: new MutationObserver(client, saveStatus(client)) }
}

test("a closed report is shown as closed in every list at once, and the lists are read again", async (t) => {
  const { asked, client, shown, save } = office(t, async () => Response.json({ report: report(2, "resolved") }))
  await save.mutate({ id: 2, status: "resolved" })
  assert.deepEqual(asked, [{ status: "resolved" }])
  for (const key of [all, floods]) {
    assert.deepEqual(shown(key), ["open", "resolved"])
    assert.equal(client.getQueryState(key)!.isInvalidated, true)
  }
})

test("a change without internet fails at once and is not made much later", async (t) => {
  t.after(() => onlineManager.setOnline(true))
  onlineManager.setOnline(false)
  const { client, shown, save } = office(t, () => Promise.reject(new TypeError("Failed to fetch")))
  await assert.rejects(save.mutate({ id: 2, status: "resolved" }))
  assert.deepEqual(shown(all), ["open", "open"])
  assert.equal(client.getQueryState(all)!.isInvalidated, true, "only the answer can be lost, so the list is read again")
})
