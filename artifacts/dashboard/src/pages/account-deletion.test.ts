import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ErrorState } from "../components/query-state"
import { useToast } from "../hooks/use-toast"

const NO_ANSWER = "The server did not answer. Check your connection and try again."
const RIDES_OPEN = "First finish the open rides, bookings and top-ups, and empty the wallet. The request stays open."

/** The page with the requests of Rosa and Joel, and a server that keeps what it is told and forgets who was deleted. */
async function openPage(t: TestContext) {
  const rows: { reference: string; name: string | null; email: string | null; role: string; status: string; requestedAt: string }[] =
    [["r1", "Rosa Cruz"], ["r2", "Joel Malana"]].map(([reference, name]) => ({ reference: reference!, name: name!, email: `${reference}@example.ph`, role: "passenger", status: "pending", requestedAt: "2026-12-28T01:00:00.000Z" }))
  const complete = (row: (typeof rows)[number]) => Object.assign(row, { status: "completed", name: null, email: null })
  const sent: unknown[] = []
  const server = { losesAnswers: false, isAway: false, refuses: false, thinks: null as Promise<void> | null }
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (server.isAway) throw new TypeError("Failed to fetch")
    const at = new URL(url, "https://x")
    if (init.method !== "PATCH") {
      const offset = Number(at.searchParams.get("offset"))
      return Response.json({ requests: rows.filter((row) => row.status === at.searchParams.get("status")).slice(offset, offset + 50), limit: 50, offset })
    }
    const body = JSON.parse(String(init.body))
    sent.push(body)
    await server.thinks
    if (server.refuses) return Response.json({ error: RIDES_OPEN }, { status: 409 })
    const row = rows.find((one) => at.pathname.endsWith(one.reference))!
    if (body.action === "complete") complete(row)
    else if (row.status !== "completed") row.status = "reviewing"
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
  const press = (words: string, name: string) =>
    happens(elementsIn(request(name)).find((el) => el.props.onClick !== undefined && textOf(el).includes(words))!.props.onClick as () => void)
  const change = (match: (props: Record<string, unknown>) => boolean, target: object) =>
    happens(() => (all().find((el) => match(el.props))!.props.onChange as (event: unknown) => void)({ target }))
  /** The server answers only when the returned function is called. */
  const hold = () => {
    let answer = () => {}
    server.thinks = new Promise((resolve) => (answer = resolve))
    return () => happens(answer)
  }
  return {
    sent,
    server,
    rows,
    complete,
    hold,
    press,
    change,
    turnPage: () => {
      const below = elementsIn(all().find((el) => el.props.footer !== undefined)!.props.footer as ReactNode)
      return happens(below.find((el) => el.props.onClick !== undefined && textOf(el).includes("Next"))!.props.onClick as () => void)
    },
    /** The legal reason that is typed at the moment. */
    reason: () => all().find((el) => String(el.props.id).endsWith("-reason"))!.props.value,
    text: () => textOf(page.tree()),
    message: () => corner.tree(),
    names: () => all().filter((el) => el.type === "h3").map((el) => textOf(el).split(" · ")[0]),
    readAgain: () => happens(() => void client.invalidateQueries()),
    /** Presses the last button for one person. The server answers when the returned function is called. */
    erase: async (name: string) => {
      const answer = hold()
      await press("Review permanent deletion", name)
      await change((props) => props.type === "checkbox", { checked: true })
      await press("Delete the personal data for good", name)
      return answer
    },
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
  assert.equal(page.message(), "Personal data deleted: The request of Rosa Cruz stands under “Completed” now, without the name.")
  await page.look("completed")
  assert.deepEqual(page.names(), ["Deleted account"])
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
  assert.equal(page.message(), "Marked as reviewing: The request of Joel Malana stands under “Reviewing” now.")
  assert.match(page.text(), /This removes for good/, "her request is still open")
})

test("somebody else was faster: the page says where the request is now", async (t) => {
  const page = await openPage(t)
  page.complete(page.rows[1]!)
  await page.press("Mark as reviewing", "Joel Malana")
  assert.equal(page.message(), "Personal data deleted: The request of Joel Malana stands under “Completed” now, without the name.")

  page.complete(page.rows[0]!)
  page.server.losesAnswers = true
  await page.press("Mark as reviewing", "Rosa Cruz")
  assert.deepEqual(page.problems(), [above("It is not sure that the request of Rosa Cruz was updated", LOOK("“Reviewing” or “Completed”"))])
})

/** A problem that stands above the list, at nobody's button. */
const above = (title: string, message: string) => [undefined, title, message, undefined, undefined]
const LOOK = (lists: string) => `It is not in this list. Look for the reference r1 under ${lists}.`

test("somebody looks at another list while an account is being deleted: the page still says that the server refused, and why", async (t) => {
  const page = await openPage(t)
  page.server.refuses = true
  const NO = "The request of Rosa Cruz could not be updated"
  let answer = await page.erase("Rosa Cruz")
  await page.look("completed")
  await answer()
  assert.deepEqual(page.problems(), [above(NO, `${RIDES_OPEN} ${LOOK("“Pending” or “Reviewing”")}`)])

  // Back in the first list before the answer: her request is there, but closed.
  await page.look("pending")
  assert.deepEqual(page.problems(), [])
  answer = await page.erase("Rosa Cruz")
  await page.look("completed")
  await page.look("pending")
  await answer()
  assert.deepEqual([page.names(), page.problems()], [["Rosa Cruz", "Joel Malana"], [above(NO, RIDES_OPEN)]])

  // It was refused at the button. Then somebody else moves the request on.
  answer = await page.erase("Rosa Cruz")
  await answer()
  assert.deepEqual(page.problems().map(([name, title]) => [name, title]), [["Rosa Cruz", NO]])
  page.rows[0]!.status = "reviewing"
  await page.readAgain()
  assert.deepEqual(page.problems(), [above(NO, `${RIDES_OPEN} ${LOOK("“Reviewing” or “Completed”")}`)])
})

test("the list has more pages: the request can also stand on another one", async (t) => {
  const page = await openPage(t)
  for (let i = 3; i <= 60; i++) page.rows.push({ ...page.rows[1]!, reference: `r${i}`, name: `Person ${i}` })
  await page.readAgain()
  page.server.refuses = true
  const answer = await page.erase("Rosa Cruz")
  await page.turnPage()
  await answer()
  assert.deepEqual(page.problems(), [above(
    "The request of Rosa Cruz could not be updated",
    `${RIDES_OPEN} It is not on this page. Look for the reference r1 on the other pages, or under “Reviewing” or “Completed”.`,
  )])
})

test("a request is marked as reviewing: the red button of an open request does not read as if something were being deleted", async (t) => {
  const page = await openPage(t)
  await page.press("Review permanent deletion", "Rosa Cruz")
  for (const name of ["Joel Malana", "Rosa Cruz"]) {
    const answer = page.hold()
    await page.press("Mark as reviewing", name)
    assert.match(page.text(), /Delete the personal data for good/, name)
    assert.doesNotMatch(page.text(), /Deleting…/, name)
    await answer()
  }
  await page.look("reviewing")
  const answer = await page.erase("Rosa Cruz")
  assert.match(page.text(), /Deleting…/)
  await answer()
})

test("a second press on “Review permanent deletion” throws nothing away", async (t) => {
  const page = await openPage(t)
  await page.press("Review permanent deletion", "Rosa Cruz")
  await page.change((props) => String(props.id).endsWith("-reason"), { value: "Ride records: the tax law asks for five years" })
  await page.press("Review permanent deletion", "Rosa Cruz")
  assert.equal(page.reason(), "Ride records: the tax law asks for five years")
  await page.press("Review permanent deletion", "Joel Malana")
  assert.equal(page.reason(), "", "but it never goes to somebody else")
})

test("no answer comes while somebody looks at another list: the page says how to find the request there", async (t) => {
  const page = await openPage(t)
  const answer = await page.erase("Rosa Cruz")
  await page.look("completed")
  page.server.losesAnswers = true
  await answer()
  assert.deepEqual(page.names(), ["Deleted account"])
  assert.deepEqual(page.problems(), [above("It is not sure that the request of Rosa Cruz was updated", "Look for the reference r1 in this list.")])
})

test("an account is deleted, but the answer gets lost: the list is read again and says where to look", async (t) => {
  const page = await openPage(t)
  await page.press("Review permanent deletion", "Rosa Cruz")
  await page.change((props) => props.type === "checkbox", { checked: true })
  page.server.losesAnswers = true
  await page.press("Delete the personal data for good", "Rosa Cruz")
  assert.deepEqual(page.names(), ["Joel Malana"])
  assert.deepEqual(page.problems(), [above("It is not sure that the request of Rosa Cruz was updated", LOOK("“Reviewing” or “Completed”"))])
  await page.look("completed")
  assert.deepEqual([page.names(), page.problems()], [["Deleted account"], []])
  assert.match(page.text(), /Referencer1/, "her reference")
})
