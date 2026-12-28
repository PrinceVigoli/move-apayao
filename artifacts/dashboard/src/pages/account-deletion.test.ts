import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getListAccountDeletionRequestsQueryKey } from "@workspace/api-client-react"
import { ErrorState } from "../components/query-state"

const LIST = getListAccountDeletionRequestsQueryKey({ status: "pending", limit: 50, offset: 0 })
const requests = {
  requests: [{ reference: "r1", name: "Rosa Cruz", email: "rosa@example.ph", role: "passenger", status: "pending", requestedAt: "2026-12-28T01:00:00.000Z" }],
  limit: 50,
  offset: 0,
}

test("a legal reason that is too short is said on the page, before anything is sent", async (t) => {
  const { default: AccountDeletion } = await import("./account-deletion")
  const sent: unknown[] = []
  globalThis.fetch = (async (_: unknown, init: RequestInit = {}) => {
    if (init.body) sent.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ requests: [] }), { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  client.setQueryData(LIST, requests)
  const page = await run(() => AccountDeletion(), (node: ReactNode) => createElement(QueryClientProvider, { client }, node))
  t.after(async () => {
    await page.end()
    client.clear()
  })
  const all = () => elementsIn(page.tree())
  const press = (words: string) =>
    act(async () => (all().find((one) => one.props.onClick && textOf(one).includes(words))!.props.onClick as () => void)())
  const change = (match: (props: Record<string, unknown>) => boolean, target: object) =>
    act(async () => (all().find((one) => match(one.props))!.props.onChange as (event: unknown) => void)({ target }))
  /** What went wrong, and where it stands: right above the button that was pressed, or above the whole list. */
  const problem = () => {
    const parts = all()
    const at = parts.findIndex((one) => one.type === ErrorState)
    const next = parts.slice(at).find((one) => one.props.onClick)
    return at < 0 ? null : [parts[at]!.props.title, parts[at]!.props.message, next && textOf(next)]
  }

  await press("Review permanent deletion")
  assert.match(textOf(page.tree()), /If you write a reason: at least 20 letters\./)
  await change((props) => props.id === "deletion-r1-reason", { value: " Tax law " })
  await change((props) => props.type === "checkbox", { checked: true })
  await press("Delete the personal data for good")
  assert.deepEqual(problem(), ["The request could not be updated", "Write the legal reason in at least 20 letters.", "Delete the personal data for good"])
  assert.deepEqual(sent, [])

  await change((props) => props.id === "deletion-r1-reason", { value: "The tax law asks for the ride receipts." })
  await press("Delete the personal data for good")
  assert.deepEqual(sent, [{ action: "complete", confirmDeletion: true, retentionReason: "The tax law asks for the ride receipts." }])
  assert.equal(problem(), null)

  // The answer is lost: it can be done all the same.
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch") }) as typeof fetch
  await act(async () => {
    client.setQueryData(LIST, requests)
    await new Promise((resolve) => setTimeout(resolve, 5))
  })
  await press("Mark as reviewing")
  assert.deepEqual(problem(), ["It is not sure that the request was updated", "The server did not answer. Check your connection and try again.", "Mark as reviewing"])
})
