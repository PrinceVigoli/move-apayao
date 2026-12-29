import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ErrorState } from "../components/query-state"
import { useToast } from "../hooks/use-toast"

const NO_ANSWER = "The server did not answer. Check your connection and try again."

/** The page with the requests of Rosa and Joel, and a server that keeps what it is told. */
async function openPage(t: TestContext) {
  const rows = [["r1", "Rosa Cruz"], ["r2", "Joel Malana"]].map(([reference, name]) => ({ reference: reference!, name: name!, email: `${reference}@example.ph`, role: "passenger", status: "pending", requestedAt: "2026-12-28T01:00:00.000Z" }))
  const sent: unknown[] = []
  const server = { losesAnswers: false, isAway: false }
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (server.isAway) throw new TypeError("Failed to fetch")
    const at = new URL(url, "https://x")
    if (init.method !== "PATCH") return Response.json({ requests: rows.filter((row) => row.status === at.searchParams.get("status")), limit: 50, offset: 0 })
    const body = JSON.parse(String(init.body))
    sent.push(body)
    const row = rows.find((one) => at.pathname.endsWith(one.reference))!
    if (row.status !== "completed") row.status = body.action === "complete" ? "completed" : "reviewing"
    if (server.losesAnswers) throw new TypeError("Failed to fetch")
    return Response.json({ request: row })
  })
  const { default: AccountDeletion } = await import("./account-deletion")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const page = await run(() => AccountDeletion(), (node: ReactNode) => createElement(QueryClientProvider, { client }, node))
  const corner = await run(() => {
    const [message] = useToast().toasts
    return message ? `${message.title}: ${message.description}` : null
  })
  t.after(async () => {
    for (const end of [corner.end, page.end]) await end()
    client.clear()
  })
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  await settle()
  const all = () => elementsIn(page.tree())
  const request = (name: string) => all().find((el) => el.type === "section" && textOf(el).includes(name))
  const happens = async (work: () => void) => {
    await act(async () => work())
    await settle()
  }
  return {
    sent,
    server,
    rows,
    text: () => textOf(page.tree()),
    message: () => corner.tree(),
    names: () => all().filter((el) => el.type === "h3").map((el) => textOf(el).split(" · ")[0]),
    press: (words: string, name: string) =>
      happens(elementsIn(request(name)).find((el) => el.props.onClick !== undefined && textOf(el).includes(words))!.props.onClick as () => void),
    change: (match: (props: Record<string, unknown>) => boolean, target: object) =>
      happens(() => (all().find((el) => match(el.props))!.props.onChange as (event: unknown) => void)({ target })),
    look: (status: string) =>
      happens(() => ((all().find((el) => el.props.toolbar !== undefined)!.props.toolbar as { props: { onValueChange: (value: string) => void } }).props.onValueChange)(status)),
    /** What went wrong, in whose request it stands and which button is above it. */
    problems: () =>
      all().filter((el) => el.type === ErrorState).map((box) => {
        const section = all().find((el) => el.type === "section" && elementsIn(el).includes(box))
        const parts = elementsIn(section)
        const before = parts.slice(0, parts.indexOf(box)).findLast((el) => el.props.onClick !== undefined)
        const after = parts.slice(parts.indexOf(box)).find((el) => el.props.onClick !== undefined)
        return [section && textOf(parts.find((el) => el.type === "h3")).split(" · ")[0], box.props.title, box.props.message, before && textOf(before), after && textOf(after)]
      }),
  }
}

test("a legal reason that is too short is said on the page, before anything is sent", async (t) => {
  const page = await openPage(t)
  await page.press("Review permanent deletion", "Rosa Cruz")
  assert.match(page.text(), /If you write a reason: at least 20 letters\./)
  await page.change((props) => props.id === "deletion-r1-reason", { value: " Tax law " })
  await page.change((props) => props.type === "checkbox", { checked: true })
  await page.press("Delete the personal data for good", "Rosa Cruz")
  assert.deepEqual(page.problems(), [["Rosa Cruz", "The request of Rosa Cruz could not be updated", "Write the legal reason in at least 20 letters.", "Review permanent deletion", "Delete the personal data for good"]])
  assert.deepEqual(page.sent, [])

  await page.change((props) => props.id === "deletion-r1-reason", { value: "The tax law asks for the ride receipts." })
  await page.press("Delete the personal data for good", "Rosa Cruz")
  assert.deepEqual(page.sent, [{ action: "complete", confirmDeletion: true, retentionReason: "The tax law asks for the ride receipts." }])
  assert.deepEqual([page.problems(), page.names()], [[], ["Joel Malana"]])
  assert.equal(page.message(), "Personal data deleted: You find Rosa Cruz under “Completed” now.")
})

test("a problem with one request never stands in the request of somebody else", async (t) => {
  const page = await openPage(t)
  await page.press("Review permanent deletion", "Rosa Cruz")
  await page.change((props) => props.id === "deletion-r1-reason", { value: "The tax law asks for the ride receipts." })
  page.server.isAway = true
  await page.press("Mark as reviewing", "Joel Malana")
  assert.deepEqual(page.problems(), [["Joel Malana", "It is not sure that the request of Joel Malana was updated", NO_ANSWER, "Review permanent deletion", undefined]])

  // It works at the second try, and what is typed for Rosa stays.
  page.server.isAway = false
  await page.press("Mark as reviewing", "Joel Malana")
  assert.deepEqual([page.problems(), page.names()], [[], ["Rosa Cruz"]])
  assert.equal(page.message(), "Marked as reviewing: You find Joel Malana under “Reviewing” now.")
  assert.match(page.text(), /This removes for good/, "her request is still open")
})

test("somebody else was faster: the page says where the request is now", async (t) => {
  const page = await openPage(t)
  page.rows[1]!.status = "completed"
  await page.press("Mark as reviewing", "Joel Malana")
  assert.equal(page.message(), "Personal data deleted: You find Joel Malana under “Completed” now.")

  page.rows[0]!.status = "completed"
  page.server.losesAnswers = true
  await page.press("Mark as reviewing", "Rosa Cruz")
  assert.match(page.text(), /The request of Rosa Cruz is not in this list any more\. Look under “Reviewing” or “Completed”\./)
})

test("an account is deleted, but the answer gets lost: the list is read again and says where to look", async (t) => {
  const page = await openPage(t)
  await page.press("Review permanent deletion", "Rosa Cruz")
  await page.change((props) => props.type === "checkbox", { checked: true })
  page.server.losesAnswers = true
  await page.press("Delete the personal data for good", "Rosa Cruz")
  assert.deepEqual([page.problems(), page.names()], [[], ["Joel Malana"]])
  assert.match(page.text(), /The request of Rosa Cruz is not in this list any more\. Look under “Completed”\./)
  await page.look("completed")
  assert.deepEqual(page.names(), ["Rosa Cruz"])
  assert.doesNotMatch(page.text(), /not in this list/)
})
