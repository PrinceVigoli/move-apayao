import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { AuditLog } from "../lib/audit-words"

const line = (id: number, over: Partial<AuditLog> = {}): AuditLog => ({
  id,
  action: "terminal.created",
  amount: null,
  metadata: { terminalId: id, after: { name: `Terminal ${id}` } },
  createdAt: new Date(Date.parse("2026-12-28T10:05:00.000Z") - (1000 - id) * 60_000).toISOString(),
  actorId: "a1",
  actorEmail: "rosa@example.ph",
  targetUserId: null,
  targetEmail: null,
  targetName: null,
  ...over,
})
const lines = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => line(from - i))

type Part = ReturnType<typeof elementsIn>[number]

/** Every part of the page, also those that are handed over as `toolbar`, `action` or `footer`. */
const parts = (node: unknown): Part[] =>
  elementsIn(node as ReactNode).flatMap((part) => [part, ...["toolbar", "action", "footer"].flatMap((slot) => parts(part.props[slot]))])

/** The page in front of a server that has these lines, newest first. */
async function auditPage(t: TestContext, log: AuditLog[], down = false) {
  const server = { log, asked: 0, down, slow: Promise.resolve() }
  t.mock.method(globalThis, "fetch", async (url: string) => {
    server.asked++
    const query = new URL(url, "http://office.test").searchParams
    const [limit, offset] = [Number(query.get("limit")), Number(query.get("offset"))]
    await server.slow
    if (server.down) return Response.json({ error: "Internal server error" }, { status: 500 })
    return Response.json({ logs: server.log.slice(offset, offset + limit), limit, offset })
  })
  const { default: AuditLogs } = await import("./audit-logs")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const around = (node: ReactNode) => createElement(QueryClientProvider, { client }, node)
  const view = await run(AuditLogs, around)
  t.after(async () => {
    await view.end()
    client.clear()
  })
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))
  const button = (words: string) => parts(view.tree()).find((part) => textOf(part as ReactNode) === words && part.props.onClick)
  await settle()
  return {
    server,
    settle,
    button,
    text: () => renderToStaticMarkup(around(view.tree())).replace(/<[^>]*>/g, "|").replace(/\|+/g, "|"),
    html: () => renderToStaticMarkup(around(view.tree())),
    names: () => [...renderToStaticMarkup(around(view.tree())).matchAll(/>Terminal (\d+)</g)].map(([, id]) => Number(id)),
    press: async (words: string, times = 1) => {
      const found = button(words)
      assert.ok(found, `there is no button "${words}"`)
      await act(async () => { for (let i = 0; i < times; i++) (found.props.onClick as () => void)() })
      await settle()
    },
    type: (words: string) => act(async () => (parts(view.tree()).find((part) => part.props.onValueChange && part.props.label)!.props.onValueChange as (text: string) => void)(words)),
    choose: (group: string) => act(async () => (parts(view.tree()).find((part) => part.props.onValueChange && !part.props.label)!.props.onValueChange as (group: string) => void)(group)),
    tryAgain: async () => {
      await act(async () => (parts(view.tree()).find((part) => part.props.onRetry)!.props.onRetry as () => void)())
      await settle()
    },
    readAgain: async () => {
      await act(async () => void client.invalidateQueries({ queryKey: ["audit-logs"] }))
      await settle()
    },
  }
}

const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i)

test("a line says what was done, by whom, about whom, what was changed and when", async (t) => {
  const page = await auditPage(t, [
    line(999, { action: "office_phone.updated", metadata: { area: "Luna", before: "09171234567", after: "09187654321", scope: "province" } }),
    line(998, {
      action: "driver.application.rejected",
      metadata: { previousStatus: "pending", newStatus: "rejected", reason: "The licence has expired", scope: "province" },
      targetUserId: "d1", targetName: "Wilma Accad", targetEmail: "wilma@example.ph",
    }),
  ])
  const text = page.text()
  assert.match(text, /\|Office phone changed\|Office phone of Luna: 0917 123 4567 → 0918 765 4321\|/)
  assert.match(text, /\|Application rejected\|Pending review → Rejected\. Reason: The licence has expired\|/)
  assert.match(text, /\|rosa@example\.ph\|/)
  assert.match(text, /\|Wilma Accad\|wilma@example\.ph\|/)
  assert.match(text, /\|28 Dec 2026, 6:04 PM\|/)
  // Nothing the office can't read, not even in the hint of a mouse.
  assert.doesNotMatch(page.html(), /office_phone|09171234567|&quot;area|scope&quot;|>d1</)
})

test("each press shows 50 older lines, until there are none", async (t) => {
  const page = await auditPage(t, lines(120, 1))
  assert.deepEqual(page.names(), down(120, 71))
  assert.match(page.text(), /\|Showing the newest 50 lines\.\|/)
  await page.press("Show older lines")
  assert.deepEqual(page.names(), down(120, 21))
  assert.match(page.text(), /\|Showing the newest 100 lines\.\|/)
  await page.press("Show older lines")
  assert.deepEqual(page.names(), down(120, 1))
  assert.match(page.text(), /\|Showing all 120 lines\. There are no older ones\.\|/)
  assert.equal(page.button("Show older lines"), undefined)
})

test("pressed twice is one step", async (t) => {
  const page = await auditPage(t, lines(220, 1))
  let answer = () => {}
  page.server.slow = new Promise((resolve) => { answer = resolve })
  const before = page.server.asked
  await page.press("Show older lines", 2)
  assert.match(page.text(), /\|Loading older lines…\|/)
  await page.press("Loading older lines…")
  assert.equal(page.server.asked, before + 1)
  answer()
  await page.settle()
  assert.deepEqual(page.names(), down(220, 121))
})

test("lines that come in meanwhile double nothing and hide nothing", async (t) => {
  const page = await auditPage(t, lines(170, 1))
  page.server.log = [...lines(178, 171), ...page.server.log]
  await page.press("Show older lines")
  assert.deepEqual(page.names(), down(170, 71))
  // The new ones stand on top as soon as the page reads the log again.
  await page.readAgain()
  assert.deepEqual(page.names(), down(178, 79))
  await page.press("Show older lines")
  await page.press("Show older lines")
  assert.deepEqual(page.names(), down(178, 1))
})

test("when the older lines do not come, the others stay and the page says so", async (t) => {
  const page = await auditPage(t, lines(80, 1))
  page.server.down = true
  await page.press("Show older lines")
  assert.deepEqual(page.names(), down(80, 31))
  assert.match(page.text(), /\|The older lines could not be loaded\./)
  assert.doesNotMatch(page.text(), /not up to date|no older ones/)
  page.server.down = false
  await page.press("Show older lines")
  assert.deepEqual(page.names(), down(80, 1))
  assert.doesNotMatch(page.text(), /could not be loaded/)
})

test("a log that could not be loaded never reads as an empty one", async (t) => {
  const page = await auditPage(t, [], true)
  assert.match(page.text(), /\|The audit logs could not be loaded\|/)
  assert.doesNotMatch(page.text(), /Nothing is written down|Showing|Internal server error/)
  page.server.down = false
  await page.tryAgain()
  assert.match(page.text(), /\|Nothing is written down yet\|/)
})

test("lines that could not be read again stay, and the page says so", async (t) => {
  const page = await auditPage(t, lines(80, 1))
  page.server.down = true
  await page.readAgain()
  assert.deepEqual(page.names(), down(80, 31))
  assert.match(page.text(), /\|The list is not up to date\|/)
  page.server.down = false
  await page.tryAgain()
  assert.doesNotMatch(page.text(), /not up to date/)
})

test("search and filter say how many lines they look at, and look at the older ones when those are shown", async (t) => {
  const sos = line(20, { action: "sos.acknowledged", metadata: { incidentId: 7 }, targetUserId: "d1", targetName: "Wilma Accad", targetEmail: "wilma@example.ph" })
  const page = await auditPage(t, [...lines(80, 21), sos, ...lines(19, 1)])
  await page.type("terminal 7")
  assert.deepEqual(page.names(), down(79, 70))
  assert.match(page.text(), /\|Search and filter look at the newest 50 lines: 10 fit\.\|/)
  await page.type("  WILMA ")
  assert.match(page.text(), /\|Nothing fits\|/)
  assert.match(page.text(), /look at the newest 50 lines: none fits\./)
  await page.press("Show older lines")
  assert.match(page.text(), /\|SOS taken\|SOS #7\|/)
  assert.match(page.text(), /\|Search and filter look at all 80 lines: 1 fits\. There are no older ones\.\|/)
  await page.type("28 dec 2026, 6:05")
  assert.match(page.text(), /none fits/)
  await page.press("Show everything")
  assert.equal(page.names().length, 79)
  await page.choose("sos")
  assert.match(page.text(), /look at all 80 lines: 1 fits\./)
})
