import { elementsIn, textOf } from "../test-support/render"
import { page as browser, run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { AppFeedback } from "@workspace/api-client-react"
import { FilterChips } from "../components/filter-chips"
import { EmptyState, ErrorState, TableSkeletonRows } from "../components/query-state"
import { WaitsBox } from "../components/waits-box"
import { useToast } from "../hooks/use-toast"
import { WAITS_POLL_MS, WAITS_QUERY } from "../lib/waits-query"

const at = "2026-12-28T02:00:00Z"
const message = (id: number, status: AppFeedback["status"] = "open"): AppFeedback => ({
  id, reporterId: "p1", category: "bug", message: "The map is white", status, reporterName: null, reporterEmail: null, platform: "android", appVersion: "1.1.0", createdAt: at, updatedAt: at,
})
const messages = (count: number, status?: AppFeedback["status"]) => Array.from({ length: count }, (_, i) => message(count - i, status))

Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => setTimeout(run) })
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })

/** The page at this address, in front of a server that holds these messages. `waiting` is the number in the menu. */
async function openPage(t: TestContext, address: string, rows: AppFeedback[], waiting?: number) {
  /** What the server says to a change that it has saved. */
  const server = { answer: async (row: AppFeedback): Promise<Response> => Response.json({ feedback: row }), reading: () => Promise.resolve() }
  const asked: string[] = []
  t.mock.method(globalThis, "fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "https://x")
    if (init.method === "PATCH") {
      const row = rows.find(({ id }) => url.pathname.endsWith(`/${id}`))!
      return server.answer(Object.assign(row, JSON.parse(String(init.body))))
    }
    asked.push(url.search)
    await server.reading()
    const [status, offset] = [url.searchParams.get("status"), Number(url.searchParams.get("offset"))]
    return Response.json({ feedback: rows.filter((row) => !status || row.status === status).slice(offset, offset + 50), limit: 50, offset })
  })
  const { default: Feedback } = await import("./feedback")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  /** The number in the menu, read so many milliseconds from now. */
  const inMenu = (count: number, later = 0) =>
    client.setQueryData(WAITS_QUERY.queryKey, { checkedAt: at, municipality: null, feedback: { count, oldestAt: at, fromPassengers: count, fromDrivers: 0 } }, { updatedAt: Date.now() + later })
  if (waiting !== undefined) inMenu(waiting)
  const location = memoryLocation({ path: address, record: true })
  const page = await run(
    () => Feedback(),
    (node) => createElement(QueryClientProvider, { client }, createElement(Router, { hook: location.hook, searchHook: location.searchHook }, node)),
  )
  const corner = await run(() => useToast().toasts[0]?.title)
  t.after(async () => {
    for (const end of [corner.end, page.end]) await end()
    client.clear()
  })
  const parts = () => elementsIn(page.tree()).flatMap((el) => [el, ...elementsIn(el.props.actions as ReactNode), ...elementsIn(el.props.action as ReactNode), ...elementsIn(el.props.footer as ReactNode)])
  const chips = () => parts().find((el) => el.type === FilterChips)!.props as unknown as { label: string; value: string; onValueChange: (value: string) => void }
  const doing = async (work: () => unknown) => {
    await act(async () => void work())
    await settle()
  }
  /** The chips that got the keyboard. */
  const focused: string[] = []
  Object.assign(browser, {
    activeElement: null,
    querySelector: (selector: string) => (selector === `[aria-label="${chips().label}"] [data-state="on"]` ? { focus: () => focused.push(chips().value) } : null),
  })
  await settle()
  /** The line below the list. */
  const below = () => textOf(parts().find((el) => el.props.footer !== undefined)!.props.footer as ReactNode)
  /** The choice of the status in the row of a message. */
  const choice = (id: number) => {
    const row = parts().find((el) => el.key === String(id))
    return elementsIn(row).find((el) => el.props.onChoose !== undefined)?.props as { value: string; onChoose: (value: string) => void } | undefined
  }
  return {
    server,
    asked,
    focused,
    choice,
    doing,
    navigate: (to: string) => doing(() => location.navigate(to)),
    address: () => location.history.at(-1),
    change: (id: number, to: string) => doing(() => choice(id)!.onChoose(to)),
    choose: (status: string) => doing(() => chips().onValueChange(status)),
    press: (words: string) => doing(() => (parts().find((el) => el.props.onClick !== undefined && textOf(el) === words)!.props.onClick as () => void)()),
    corner: () => corner.tree(),
    trouble: () => parts().filter((el) => el.type === ErrorState).map((el) => `${el.props.title}: ${el.props.message}`).join(),
    empty: () => parts().filter((el) => el.type === EmptyState).map((el) => `${el.props.title}: ${el.props.description || ""}`).join(),
    hint: () => parts().find((el) => el.props.flush)!.props.description || "",
    pageNumber: () => /Page \d+/.exec(below())?.[0],
    below,
    box: () => {
      const { waiting, href } = (parts().find((el) => el.type === WaitsBox)?.props ?? {}) as { waiting?: { label: string } | null; href?: string }
      return waiting ? `${waiting.label} ${href}` : null
    },
    menuSays: (count: number) => doing(() => inMenu(count, 1000)),
    isLoading: () => parts().some((el) => el.type === TableSkeletonRows),
    /** Something here must be read: a new version of the page would take it away. */
    keepsPage: () => parts().some((el) => el.props["data-keeps-page"]),
    numberIsAskedAgain: () => client.getQueryState(WAITS_QUERY.queryKey)!.isInvalidated,
  }
}

test("a new status is saved, but the answer gets lost: the page says so and looks again", async (t) => {
  const page = await openPage(t, "/feedback", [message(7)], 1)
  page.server.answer = async () => { throw new TypeError("Failed to fetch") }
  assert.equal(page.choice(7)!.value, "open")
  assert.equal(page.keepsPage(), false)
  await page.change(7, "resolved")
  assert.equal(page.keepsPage(), true)
  assert.equal(page.trouble(), "It is not sure that the status was changed: The server did not answer. Check your connection and try again.")
  assert.equal(page.choice(7)!.value, "resolved", "the list is read again and shows it")
  assert.equal(page.numberIsAskedAgain(), true, "and so is the number in the menu")

  page.server.answer = async () => Response.json({ error: "This feedback was deleted." }, { status: 404 })
  await page.change(7, "reviewing")
  assert.equal(page.trouble(), "Status not changed: This feedback was deleted.")
  await page.choose("resolved")
  assert.equal(page.trouble(), "")
})

test("a message that somebody has read leaves the new ones; the page says where it is, and the keyboard is not lost", async (t) => {
  const page = await openPage(t, "/feedback?status=open", [message(9), message(8), message(7, "resolved")], 2)
  assert.deepEqual(page.asked, ["?limit=50&offset=0&status=open"])
  assert.equal(page.hint(), 'When you have read a message, choose "Resolved". Then it no longer waits on the first page.')
  await page.change(9, "reviewing")
  assert.equal(page.corner(), 'The message stands under "Reviewing" now.')
  assert.deepEqual([page.choice(9), page.choice(8)?.value], [undefined, "open"])
  assert.deepEqual(page.focused, ["open"])
  assert.equal(page.numberIsAskedAgain(), true)

  await page.change(8, "resolved")
  assert.equal(page.corner(), 'The message stands under "Resolved" now.')
  assert.equal(page.empty(), "No new messages: ")
  assert.equal(page.hint(), "", "nothing is left to read")

  await page.press("Show all messages")
  assert.deepEqual([page.address(), page.choice(9)?.value, page.choice(8)?.value], ["/feedback", "reviewing", "resolved"])
  assert.deepEqual(page.focused, ["open", "open", "all"], "the pressed button is gone")
})

test("where the message stays in the list, nobody is told where it is or sent away from it", async (t) => {
  const page = await openPage(t, "/feedback", [message(9)], 1)
  const before = page.corner()
  await page.change(9, "reviewing")
  assert.equal(page.choice(9)?.value, "reviewing")
  assert.deepEqual([page.corner(), page.focused], [before, []])
})

test("the answer comes after another choice: the page looks at the list that is shown then, and leaves the keyboard where it is", async (t) => {
  const page = await openPage(t, "/feedback?status=open", [message(9), message(8)])
  let answer = () => {}
  page.server.answer = (row) => new Promise((resolve) => (answer = () => resolve(Response.json({ feedback: row }))))
  const before = page.corner()
  await page.change(9, "resolved")
  await page.choose("resolved")
  await page.doing(() => answer())
  assert.equal(page.corner(), before, "it stands in this list")

  await page.choose("open")
  await page.change(8, "reviewing")
  await page.choose("resolved")
  Object.assign(browser, { activeElement: { id: "another button" } })
  await page.doing(() => answer())
  assert.equal(page.corner(), 'The message stands under "Reviewing" now.')
  assert.deepEqual(page.focused, [])
})

test("while there are new messages, a box above every other list leads to them", async (t) => {
  for (const [address, waiting, box] of [
    ["/feedback", 2, "2 new messages about the app /feedback?status=open"],
    ["/feedback?status=resolved", 1, "1 new message about the app /feedback?status=open"],
    ["/feedback?status=open", 2, null],
    ["/feedback", 0, null],
    ["/feedback", undefined, null],
  ] as const) assert.equal((await openPage(t, address, [message(9)], waiting)).box(), box, `${address} ${waiting}`)
})

test("a message that comes in while the page is open shows up by itself, when the number in the menu does", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const rows: AppFeedback[] = []
  const page = await openPage(t, "/feedback?status=open", rows)
  assert.equal(page.empty(), "No new messages: ")
  rows.push(message(9))
  await page.doing(() => t.mock.timers.tick(WAITS_POLL_MS))
  assert.deepEqual([page.empty(), page.choice(9)?.value], ["", "open"])
})

test("the menu knows of a new message first: the page reads again at once, and until then it does not say that there are none", async (t) => {
  for (const address of ["/feedback?status=open", "/feedback"]) {
    const rows: AppFeedback[] = []
    const page = await openPage(t, address, rows, 0)
    assert.deepEqual([page.empty() !== "", page.isLoading()], [true, false], address)
    rows.push(message(9))
    let read = () => {}
    page.server.reading = () => new Promise((resolve) => (read = resolve))
    await page.menuSays(1)
    assert.deepEqual([page.empty(), page.isLoading()], ["", true], address)
    assert.match(page.below(), /^Page 1P/, "no 0 beside a number in the menu")
    await page.doing(() => read())
    assert.deepEqual([page.choice(9)?.value, page.isLoading()], ["open", false], address)
    assert.match(page.below(), /^Page 1 · 1 item on this pageP/)
  }
})

test("a list that does not hold every new message is not compared with the number in the menu", async (t) => {
  for (const [address, rows] of [["/feedback?status=resolved", []], ["/feedback?status=open", messages(60)]] as const) {
    const page = await openPage(t, address, [...rows])
    await page.menuSays(70)
    assert.deepEqual([page.asked.length, page.numberIsAskedAgain()], [1, false], address)
  }
})

test("another choice starts at its first page, whoever makes it: a chip, the menu or Back", async (t) => {
  const page = await openPage(t, "/feedback?status=resolved", [...messages(60, "resolved"), ...messages(60)])
  await page.press("Next")
  assert.deepEqual([page.asked.at(-1), page.pageNumber()], ["?limit=50&offset=50&status=resolved", "Page 2"])
  await page.navigate("/feedback")
  assert.deepEqual([page.asked.at(-1), page.pageNumber()], ["?limit=50&offset=0", "Page 1"])
  await page.press("Next")
  await page.choose("open")
  assert.deepEqual([page.asked.at(-1), page.pageNumber()], ["?limit=50&offset=0&status=open", "Page 1"])
  await page.navigate("/feedback?status=resolved")
  assert.equal(page.pageNumber(), "Page 1", "not where it was left")
  assert.deepEqual(page.asked.filter((question) => question.includes("offset=50")), ["?limit=50&offset=50&status=resolved", "?limit=50&offset=50"])
})

test("an empty second page does not say that there are no new messages", async (t) => {
  const page = await openPage(t, "/feedback?status=open", messages(51))
  await page.press("Next")
  await page.change(1, "resolved")
  assert.equal(page.empty(), 'No messages on this page: Press "Previous" to go back.')
})
