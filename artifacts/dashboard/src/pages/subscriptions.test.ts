import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { Subscription, User } from "@workspace/api-client-react"

const subscription = (userId: string) =>
  ({ id: userId, userId, plan: "premium_monthly", status: "active", startsAt: "2026-12-01T00:00:00Z", expiresAt: "2027-01-01T00:00:00Z" }) as unknown as Subscription
const user = (id: string, fullName: string | null) => ({ id, fullName, email: `${id}@x.ph` }) as User

/** The first cell of each subscription. */
async function people(subscriptions: Subscription[], users?: User[]) {
  const { default: Subscriptions } = await import("./subscriptions")
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false, staleTime: Infinity } } })
  client.setQueryData(["list-subscriptions", 50, 0], { subscriptions })
  if (users) client.setQueryData(["list-users", 100, 0], { users })
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Subscriptions)))
  const [, body] = html.split("<tbody")
  return body!.split("<tr").slice(1).map((line) => line.split("</td>")[0]!.replace(/^[^>]*>/, "").replace(/<[^>]*>/g, "|").replace(/\|+/g, "|"))
}

test("a subscriber who is not in the list of names: the page says why, and nothing looks like a fault", async () => {
  const lines = await people([subscription("wilma"), subscription("older"), subscription("nameless")], [user("wilma", "Wilma Accad"), user("nameless", null)])
  assert.deepEqual(lines, [
    "|Wilma Accad|Code |wilma|",
    "|Not among the newest 100 accounts|Code |older|",
    "|No name|Code |nameless|",
  ])
})

test("as long as the names are not there the page says so", async () => {
  assert.deepEqual(await people([subscription("wilma")]), ["|Name not loaded|Code |wilma|"])
})
