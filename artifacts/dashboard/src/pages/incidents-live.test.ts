import { elementsIn, textOf } from "../test-support/render"
import { page as browser, run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ReportControl, ReportQuestionView, type ReportControlProps, type ReportQuestionViewProps } from "../components/incident-status"
import { TableSkeletonRows } from "../components/query-state"
import { Select } from "../components/ui/select"
import { WAITS_QUERY } from "../lib/waits-query"

const row = (id: number, over: object = {}) => ({
  id, reporterId: "r1", type: "accident", lat: 18.3, lon: 121.4, severity: "low", status: "open", createdAt: "2026-12-28T10:05:00.000Z", ...over,
})
type Row = ReturnType<typeof row>

const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })

/** The page at this address, in front of a server that holds these reports, the newest first. */
async function open(t: TestContext, address: string, reports: Row[], user: object = { role: "admin" }) {
  const account = { id: "a1", email: "office@example.ph", ...user }
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => JSON.stringify(account), setItem() {}, removeItem() {} } })
  const asked: string[] = []
  const save = (id: number, status: string) => {
    reports = reports.map((report) => (report.id === id ? { ...report, status } : report))
    return Response.json({ report: reports.find((report) => report.id === id) })
  }
  /** A test can put something else in the place of these: what the server does with a change, and before it reads a list. */
  const server = { change: async (id: number, status: string): Promise<Response> => save(id, status), save, reading: () => Promise.resolve(), add: (report: Row) => void (reports = [report, ...reports]) }
  t.mock.method(globalThis, "fetch", async (address: string, init: RequestInit = {}) => {
    if (address.includes("/auth/refresh")) return Response.json({ accessToken: "token", expiresIn: 900 })
    if (address.includes("/auth/")) return Response.json({ user: account })
    const url = new URL(address, "https://x")
    if (init.method === "PATCH") return server.change(Number(url.pathname.split("/").at(-1)), JSON.parse(String(init.body)).status)
    asked.push(url.search)
    await server.reading()
    const [type, status, withoutSos] = ["type", "status", "withoutSos"].map((word) => url.searchParams.get(word))
    const found = reports.filter((report) => (!type || report.type === type) && (!status || report.status === status) && (withoutSos !== "true" || report.type !== "sos"))
    return Response.json({ reports: found, limit: 100, offset: 0 })
  })

  const focused: string[] = []
  Object.assign(browser, { activeElement: null, getElementById: (id: string) => (id.startsWith("report-status") ? { focus: () => focused.push(id) } : null) })

  const { default: Incidents } = await import("./incidents")
  const { AuthProvider } = await import("../lib/auth-context")
  const { useToast } = await import("../hooks/use-toast")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const location = memoryLocation({ path: address, record: true })
  const view = await run(
    () => Incidents(),
    (node) => createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(Router, { hook: location.hook, searchHook: location.searchHook }, node))),
  )
  const messages = await run(() => {
    const [message] = useToast().toasts
    return `${message?.title}: ${message?.description}`
  })
  t.after(async () => {
    for (const end of [messages.end, view.end]) await end()
    client.clear()
  })
  await settle()

  const parts = () => elementsIn(view.tree()).flatMap((el) => [el, ...elementsIn(el.props.actions as ReactNode), ...elementsIn(el.props.action as ReactNode)])
  const doing = async (work: () => unknown) => {
    await act(async () => void work())
    await settle()
  }
  return {
    server,
    asked,
    focused,
    client,
    address: () => location.history.at(-1),
    /** The number in the menu, read a moment after the list. */
    menuSays: (count: number) =>
      doing(() => client.setQueryData(WAITS_QUERY.queryKey, { checkedAt: "2026-12-28T10:06:00.000Z", reports: { count, oldestAt: null } }, { updatedAt: Date.now() + 1000 })),
    isLoading: () => parts().some((el) => el.type === TableSkeletonRows),
    message: messages.tree,
    words: () => parts().flatMap((el) => [el.props.title, el.props.description]).filter((text) => typeof text === "string"),
    rows: () => parts().filter((el) => el.type === ReportControl).map((el) => (el.props as unknown as ReportControlProps).report.id),
    control: (id: number) => parts().find((el) => el.type === ReportControl && (el.props as unknown as ReportControlProps).report.id === id)!.props as unknown as ReportControlProps,
    question: () => parts().find((el) => el.type === ReportQuestionView)?.props as unknown as ReportQuestionViewProps,
    /** Chooses in the last filter, which is the one for the status. */
    chooseStatus: (status: string) => doing(() => (parts().filter((el) => el.type === Select).at(-1)!.props.onValueChange as (value: string) => void)(status)),
    press: (words: string) => doing(() => (parts().find((el) => el.props.onClick !== undefined && textOf(el) === words)!.props.onClick as () => void)()),
    doing,
  }
}

test("'Mark as reviewing': after a lost answer the message does not say the opposite of the list behind it", async (t) => {
  const page = await open(t, "/incidents", [row(12)])
  page.server.change = async (id, status) => {
    page.server.save(id, status)
    throw new TypeError("Failed to fetch")
  }
  await page.doing(() => page.control(12).onReview())
  assert.equal(page.control(12).report.status, "reviewing")
  assert.equal(page.message(), "It is not sure that Accident #12 was changed: The server did not answer. Check your connection and try again.")
  page.server.change = async () => Response.json({ error: "This report is closed." }, { status: 409 })
  await page.doing(() => page.control(12).onReview())
  assert.equal(page.message(), "Accident #12 was not changed: This report is closed.")
})

test("a report that somebody starts with leaves the open ones; a message says where it is, and the keyboard is not lost", async (t) => {
  const page = await open(t, "/incidents?status=open", [row(31, { type: "sos" }), row(30), row(29, { type: "flood" })])
  page.client.setQueryData(WAITS_QUERY.queryKey, {})
  assert.deepEqual(page.rows(), [30, 29])
  // The row goes at once, not when the list has been read again.
  const slow: (() => void)[] = []
  page.server.reading = () => new Promise((resolve) => slow.push(resolve))
  await page.doing(() => page.control(30).onReview())
  assert.deepEqual(page.rows(), [29])
  assert.equal(page.message(), 'Accident #30: It stands under "Reviewing" now.')
  assert.deepEqual(page.focused, ["report-status-filter"])
  assert.equal(page.client.getQueryState(WAITS_QUERY.queryKey)!.isInvalidated, true, "the number in the menu is asked for again")

  await page.doing(() => page.control(29).onAsk("resolved"))
  await page.doing(() => page.question().onConfirm())
  assert.equal(page.message(), 'Flood #29: It stands under "Resolved" now.')
  assert.ok(page.words().includes("No open reports"), page.words().join())

  page.server.reading = () => Promise.resolve()
  for (const read of slow) read()
  await page.press("Show all reports")
  assert.deepEqual([page.address(), page.rows()], ["/incidents", [30, 29]])
  assert.equal(page.focused.length, 2, "the pressed button is gone")
})

test("the menu knows of a new report first: the page reads again at once, and until then it does not say that there are none", async (t) => {
  for (const address of ["/incidents?status=open", "/incidents"]) {
    // The SOS is no part of this number, and an older server sends it all the same.
    const page = await open(t, address, [row(31, { type: "sos" })])
    const says = () => page.words().filter((words) => /^No (open )?reports/.test(String(words))).length
    assert.deepEqual([says(), page.isLoading()], [1, false], address)
    let read = () => {}
    page.server.reading = () => new Promise((resolve) => (read = resolve))
    await page.menuSays(1)
    assert.deepEqual([says(), page.isLoading()], [0, true], address)
    page.server.add(row(32))
    await page.doing(() => read())
    assert.deepEqual([page.rows(), page.isLoading()], [[32], false], address)
  }
})

test("a list that does not hold every open report is not compared with the number in the menu", async (t) => {
  const floods = Array.from({ length: 100 }, (_, i) => row(200 - i, { type: "flood" }))
  for (const [address, reports] of [["/incidents?status=resolved", []], ["/incidents?type=flood", []], ["/incidents?status=open", floods]] as const) {
    const page = await open(t, address, [...reports])
    await page.menuSays(143)
    assert.equal(page.asked.length, 1, address)
    assert.equal(page.client.getQueryState(WAITS_QUERY.queryKey)!.isInvalidated, false, address)
  }
})

test("where the changed report stays in the list, nobody is sent away from it", async (t) => {
  const page = await open(t, "/incidents", [row(30)])
  await page.doing(() => page.control(30).onReview())
  assert.equal(page.control(30).report.status, "reviewing")
  await page.doing(() => page.control(30).onAsk("resolved"))
  await page.doing(() => page.question().onConfirm())
  assert.equal(page.message(), "The report is closed: Accident #30")
  assert.deepEqual([page.rows(), page.focused], [[30], []])
})

test("the answer comes after another choice: the message is about the list that is shown then, and the keyboard stays where it is", async (t) => {
  const page = await open(t, "/incidents", [row(30), row(29)])
  let answer = () => {}
  page.server.change = (id, status) => new Promise((resolve) => (answer = () => resolve(page.server.save(id, status))))
  await page.doing(() => page.control(30).onReview())
  await page.chooseStatus("open")
  Object.assign(browser, { activeElement: { id: "report-29-control" } })
  await page.doing(() => answer())
  assert.equal(page.message(), 'Accident #30: It stands under "Reviewing" now.')
  assert.deepEqual([page.rows(), page.focused], [[29], []])
})

test("the province asks the server for its choice; a town always asks the same question, because each one stands in the audit logs", async (t) => {
  const reports = [row(31, { type: "sos", status: "resolved" }), row(30)]
  const province = await open(t, "/incidents", reports)
  await province.chooseStatus("open")
  assert.equal(province.address(), "/incidents?status=open")
  assert.deepEqual(province.asked, ["?limit=100&offset=0&withoutSos=true", "?limit=100&offset=0&withoutSos=true&status=open"])

  const town = await open(t, "/incidents", reports, { role: "municipal_admin", municipality: "Luna" })
  assert.deepEqual(town.rows(), [31])
  await town.chooseStatus("open")
  assert.deepEqual([town.address(), town.rows()], ["/incidents?status=open", []])
  await town.press("Clear filters")
  assert.deepEqual(town.rows(), [31])
  assert.deepEqual(town.asked, ["?limit=100&offset=0&type=sos"])
})

test("in the SOS history 'Clear filters' brings back all SOS, not the reports", async (t) => {
  const page = await open(t, "/incidents?type=sos&status=open", [row(31, { type: "sos", status: "resolved" }), row(30)])
  assert.deepEqual(page.rows(), [])
  await page.press("Clear filters")
  assert.deepEqual([page.address(), page.rows()], ["/incidents?type=sos", [31]])
})
