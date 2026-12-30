import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { MutationObserver, QueryClient, QueryObserver, onlineManager } from "@tanstack/react-query"
import { getListIncidentsQueryKey, type IncidentReport, type ListIncidentsResponse } from "@workspace/api-client-react"
import { saveStatus } from "./incident-save"
import { WAITS_QUERY } from "./waits-query"

const report = (id: number, status: IncidentReport["status"]): IncidentReport => ({
  id, reporterId: "r1", type: "flood", lat: 18.3, lon: 121.4, severity: "low", status, createdAt: "2026-12-28T10:05:00.000Z",
})
const all = getListIncidentsQueryKey({ limit: 50, offset: 0 })
const floods = getListIncidentsQueryKey({ limit: 50, offset: 0, type: "flood" })

/** A browser with two lists open; `answer` is what the server says to the change of this report. */
function office(t: TestContext, answer: (id: number) => Promise<Response>) {
  const asked: unknown[] = []
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit = {}) => {
    asked.push(JSON.parse(String(init.body)))
    return answer(Number(url.split("/").at(-1)))
  })
  const client = new QueryClient()
  for (const key of [all, floods]) client.setQueryData(key, { reports: [report(1, "open"), report(2, "open")], limit: 50, offset: 0 })
  client.setQueryData(WAITS_QUERY.queryKey, { checkedAt: "2026-12-28T10:06:00.000Z" })
  const shown = (key: readonly unknown[]) => client.getQueryData<ListIncidentsResponse>(key)!.reports.map(({ status }) => status)
  const askedAgain = (key: readonly unknown[]) => client.getQueryState(key)!.isInvalidated
  return { asked, client, shown, askedAgain, save: new MutationObserver(client, saveStatus(client)) }
}

test("a closed report is shown as closed in every list at once, and the lists and the numbers in the menu are read again", async (t) => {
  const { asked, shown, askedAgain, save } = office(t, async () => Response.json({ report: report(2, "resolved") }))
  await save.mutate({ id: 2, status: "resolved" })
  assert.deepEqual(asked, [{ status: "resolved" }])
  for (const key of [all, floods]) {
    assert.deepEqual(shown(key), ["open", "resolved"])
    assert.equal(askedAgain(key), true)
  }
  assert.equal(askedAgain(WAITS_QUERY.queryKey), true)
})

test("while a list is being read, one change after the other is shown in it and stays", async (t) => {
  const { client, shown, save } = office(t, async (id) => Response.json({ report: report(id, "resolved") }))
  t.after(new QueryObserver(client, { queryKey: all, queryFn: () => new Promise(() => {}) }).subscribe(() => {}))
  await save.mutate({ id: 1, status: "resolved" })
  assert.deepEqual(shown(all), ["resolved", "open"])
  await save.mutate({ id: 2, status: "resolved" })
  assert.deepEqual(shown(all), ["resolved", "resolved"])
})

test("a list that is opened at that moment can be from before the change, so it is read once more", async (t) => {
  const { client, save } = office(t, async () => Response.json({ report: report(2, "resolved") }))
  let readings = 0
  const resolved = new QueryObserver(client, {
    queryKey: getListIncidentsQueryKey({ limit: 50, offset: 0, status: "resolved" }),
    queryFn: () => {
      readings++
      return new Promise(() => {})
    },
  })
  t.after(resolved.subscribe(() => {}))
  await save.mutate({ id: 2, status: "resolved" })
  assert.equal(readings, 2)
})

test("a change without internet fails at once and is not made much later", async (t) => {
  t.after(() => onlineManager.setOnline(true))
  onlineManager.setOnline(false)
  const { shown, askedAgain, save } = office(t, () => Promise.reject(new TypeError("Failed to fetch")))
  await assert.rejects(save.mutate({ id: 2, status: "resolved" }))
  assert.deepEqual(shown(all), ["open", "open"])
  for (const key of [all, WAITS_QUERY.queryKey]) assert.equal(askedAgain(key), true, "only the answer can be lost, so it is read again")
})
