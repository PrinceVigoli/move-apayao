import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { QueryClient, QueryObserver } from "@tanstack/react-query"
import {
  getGetAdminSosQueryKey,
  getListActiveSosQueryKey,
  getListIncidentsQueryKey,
  type AdminSos,
  type AdminSosListResponse,
  type AdminSosResponse,
} from "@workspace/api-client-react"
import { anSos, closedSos, takenSos } from "../test-support/sos"
import { cachedSos, sendSosAction } from "./sos-send"

const DETAIL = getGetAdminSosQueryKey(7)
const LIST = getListActiveSosQueryKey()
const ME = { id: "admin-1", name: "Rosa Tamayo" }
const READ_AT = Date.parse("2026-12-28T10:06:55.000Z")

/** A browser that shows SOS 7 on its own page and in the list, next to a second one. */
function browser(sos: AdminSos | null = anSos()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const items = sos ? [anSos({ id: 9 }), sos] : [anSos({ id: 9 })]
  client.setQueryData<AdminSosListResponse>(LIST, { items, serverTime: "2026-12-28T10:07:00.000Z" }, { updatedAt: READ_AT })
  if (sos) client.setQueryData<AdminSosResponse>(DETAIL, { sos })
  return client
}

const page = (client: QueryClient) => client.getQueryData<AdminSosResponse>(DETAIL)?.sos
const list = (client: QueryClient) => client.getQueryData<AdminSosListResponse>(LIST)!.items

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/** Answers each request in turn and keeps what was sent. */
function server(t: TestContext, ...answers: Array<() => Response | Promise<Response>>) {
  const sent: Array<{ url: string; method?: string; body: unknown }> = []
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    sent.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null })
    const next = answers.shift()
    if (!next) throw new Error(`nobody expected a request to ${url}`)
    return next()
  })
  return sent
}

const report = (over: object = {}) => ({
  report: {
    id: 7,
    reporterId: "driver-1",
    type: "sos",
    status: "resolved",
    resolvedAt: "2026-12-28T10:20:00.000Z",
    resolvedBy: ME.id,
    cancelledByReporter: false,
    closingResult: "help_came",
    closingNote: "The Luna police brought her home.",
    ...over,
  },
})

test("who takes an SOS sees it at once on its page and in the list", async (t) => {
  const client = browser()
  const sent = server(t, () => answer(200, { sos: takenSos() }))
  const result = await sendSosAction(client, { id: 7, action: "acknowledge", me: ME })

  assert.deepEqual(sent, [{ url: "/api/admin/sos/7/acknowledge", method: "POST", body: null }])
  assert.equal(result.ok, true)
  assert.equal(result.copy.title, "You take care of this SOS")
  assert.equal(page(client)?.acknowledgedBy?.name, "Rosa Tamayo")
  assert.deepEqual(list(client).map((sos) => [sos.id, sos.status]), [[9, "open"], [7, "reviewing"]])
  // "2 minutes ago" is counted from when the list was read, and that has not changed.
  assert.equal(client.getQueryState(LIST)?.dataUpdatedAt, READ_AT)
})

test("an older answer that comes late does not bring the old state back", async (t) => {
  const client = browser()
  let late: (value: AdminSosResponse) => void = () => {}
  const reads = [() => new Promise<AdminSosResponse>((resolve) => (late = resolve)), async () => ({ sos: takenSos() })]
  const observer = new QueryObserver<AdminSosResponse>(client, { queryKey: DETAIL, queryFn: () => reads.shift()!() })
  const seen: string[] = []
  const stop = observer.subscribe(({ data }) => data && seen.push(data.sos.status))
  t.after(stop)

  server(t, () => answer(200, { sos: takenSos() }))
  await sendSosAction(client, { id: 7, action: "acknowledge", me: ME })
  late({ sos: anSos() })
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(page(client)?.status, "reviewing")
  assert.equal(seen.lastIndexOf("open") < seen.indexOf("reviewing"), true, seen.join())
  assert.equal(reads.length, 0, "the page asks again after the change")
})

test("closing sends how it ended and what happened, and the page shows both at once", async (t) => {
  const client = browser(takenSos())
  client.setQueryData(getListIncidentsQueryKey({ type: "sos" }), { items: [] })
  const sent = server(t, () => answer(200, report()))
  const result = await sendSosAction(client, {
    id: 7,
    action: "resolve",
    closing: { result: "help_came", note: "  The Luna police brought her home.\n" },
    me: ME,
  })

  assert.deepEqual(sent, [
    {
      url: "/api/incidents/7",
      method: "PATCH",
      body: { status: "resolved", closingResult: "help_came", closingNote: "The Luna police brought her home." },
    },
  ])
  assert.equal(result.ok, true)
  assert.deepEqual(page(client), closedSos())
  assert.deepEqual(list(client).map((sos) => sos.id), [9], "a closed SOS leaves the list")
  assert.equal(client.getQueryState(getListIncidentsQueryKey({ type: "sos" }))?.isInvalidated, true, "the history is read again")
})

test("without words no note is sent, and the page shows what the server has stored", async (t) => {
  const client = browser(takenSos())
  // The first press had arrived although its answer was lost: the server keeps that one.
  const sent = server(t, () => answer(200, report({ closingResult: "driver_safe", closingNote: null })))
  await sendSosAction(client, { id: 7, action: "resolve", closing: { result: "other", note: "  " }, me: ME })
  assert.deepEqual(sent[0]!.body, { status: "resolved", closingResult: "other" })
  assert.equal(page(client)?.closingResult, "driver_safe")
  assert.equal(page(client)?.closingNote, null)
})

test("a server from before this page closes the SOS without the result", async (t) => {
  const client = browser(takenSos())
  server(t, () => answer(200, report({ closingResult: undefined, closingNote: undefined })))
  const result = await sendSosAction(client, { id: 7, action: "resolve", closing: { result: "other", note: "" }, me: ME })
  assert.equal(result.ok, true)
  assert.equal(page(client)?.status, "resolved")
  assert.equal(page(client)?.closingResult, null)
})

test("a broken connection changes nothing, and the same press works later", async (t) => {
  const client = browser()
  server(
    t,
    () => Promise.reject(new TypeError("Failed to fetch")),
    () => answer(200, { sos: takenSos(), idempotentReplay: true }),
  )
  const press = () => sendSosAction(client, { id: 7, action: "acknowledge", me: ME })
  assert.deepEqual(await press(), {
    ok: false,
    again: true,
    copy: {
      title: "It is not sure that you have taken it",
      description: "The server did not answer. Check your connection and press again: that does no harm.",
    },
  })
  assert.equal(page(client)?.status, "open")
  const second = await press()
  assert.equal(second.ok, true)
  assert.equal(second.copy.title, "You have already taken this SOS")
})

test("a server that never answers is given up after 20 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const client = browser()
  t.mock.method(
    globalThis,
    "fetch",
    (_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))),
  )
  const press = sendSosAction(client, { id: 7, action: "resolve", closing: { result: "other", note: "" }, me: ME })
  await Promise.resolve()
  t.mock.timers.tick(20_000)
  const result = await press
  assert.equal(result.ok, false)
  assert.equal(result.copy.description, "The server did not answer. Check your connection and press again: that does no harm.")
})

test("who comes second reads who was first, and the page shows it at once", async (t) => {
  const client = browser()
  const other = takenSos({ acknowledgedBy: { id: "admin-2", name: "Ben Agustin" } })
  server(t, () => answer(409, { error: "x", code: "SOS_ALREADY_ACKNOWLEDGED", sos: other }))
  const result = await sendSosAction(client, { id: 7, action: "acknowledge", me: ME })
  assert.deepEqual(result, {
    ok: false,
    again: false,
    copy: { title: "Already taken", description: "Ben Agustin has already taken this SOS." },
  })
  assert.equal(page(client)?.acknowledgedBy?.name, "Ben Agustin")
  assert.equal(list(client)[1]?.status, "reviewing")
})

test("somebody else closed it first: the answer has only a number for that admin, so the name is read", async (t) => {
  const conflict = () => answer(409, { error: "x", code: "SOS_CLOSED", ...report({ resolvedBy: "admin-2" }) })
  const press = (client: QueryClient) =>
    sendSosAction(client, { id: 7, action: "resolve", closing: { result: "other", note: "" }, me: ME })

  const client = browser(takenSos())
  const sent = server(t, conflict, () => answer(200, { sos: closedSos({ resolvedBy: { id: "admin-2", name: "Ben Agustin" } }) }))
  assert.deepEqual(await press(client), {
    ok: false,
    again: false,
    copy: { title: "Already closed", description: "Ben Agustin has already closed this SOS." },
  })
  assert.deepEqual(sent.map(({ url }) => url), ["/api/incidents/7", "/api/admin/sos/7"])
  assert.equal(page(client)?.resolvedBy?.name, "Ben Agustin")
  assert.deepEqual(list(client).map((sos) => sos.id), [9])

  t.mock.restoreAll()
  server(t, conflict, () => Promise.reject(new TypeError("Failed to fetch")))
  const unknown = await press(browser(takenSos()))
  assert.equal(unknown.copy.description, "This SOS is already closed.", "without the name it is still the truth")
})

test("a second press on closing can't work when somebody else has closed it", async (t) => {
  for (const [status, body, again] of [
    [409, { error: "x", code: "SOS_CLOSED", ...report({ resolvedBy: "admin-2" }) }, false],
    [404, { error: "x" }, false],
    [403, { error: "x" }, false],
    [500, { error: "x" }, true],
  ] as const) {
    const client = browser(takenSos())
    server(t, () => answer(status, body))
    const result = await sendSosAction(client, { id: 7, action: "resolve", closing: { result: "other", note: "" }, me: ME })
    assert.deepEqual([result.ok, !result.ok && result.again], [false, again], String(status))
    t.mock.restoreAll()
  }
})

test("the SOS as this browser last read it: from its page, else from the list", () => {
  const client = browser()
  assert.equal(cachedSos(client, 7)?.driver.name, "Wilma Accad")
  assert.equal(cachedSos(client, 9)?.id, 9, "never opened")
  assert.equal(cachedSos(client, 8), undefined)
  assert.equal(cachedSos(new QueryClient(), 7), undefined)
})
