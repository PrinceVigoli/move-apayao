import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getGetActiveFarePolicyQueryKey, type FarePolicy } from "@workspace/api-client-react"

const policy: FarePolicy = {
  id: 6, name: "December fares", baseFare: 55, perKmFare: 9.5, minimumFare: 60, extraPassengerFare: 15,
  isActive: true, createdBy: "a1", createdAt: "2026-12-28T10:05:00.000Z",
}

/** The form with the fares of today, and the message in the corner. */
async function farePage(t: { after: (end: () => Promise<void>) => void }) {
  const { default: FarePolicyPage } = await import("./fare-policy")
  const { useToast } = await import("../hooks/use-toast")
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  client.setQueryData(getGetActiveFarePolicyQueryKey(), { policy })
  const around = (node: ReactNode) => createElement(QueryClientProvider, { client }, node)
  const page = await run(() => FarePolicyPage(), around)
  const editor = elementsIn(page.tree()).find((element) => element.props.active !== undefined)!
  const view = await run(() => (editor.type as (props: unknown) => ReactNode)(editor.props), around)
  let seconds = 0
  const messages = await run(() => {
    const [message] = useToast().toasts
    seconds = (message?.duration ?? 5_000) / 1_000
    return `${message?.title}: ${message?.description}`
  })
  t.after(async () => {
    for (const end of [messages.end, view.end, page.end]) await end()
    client.clear()
  })
  const find = (match: (element: ReturnType<typeof elementsIn>[number]) => boolean) => elementsIn(view.tree()).find(match)!
  return {
    message: () => messages.tree(),
    messageStays: () => seconds,
    question: () => find((element) => element.props.onOpenChange !== undefined).props.open,
    type: (id: string, value: string) =>
      act(async () => (find((element) => element.props.id === id).props.onChange as (event: unknown) => void)({ target: { value } })),
    save: () => act(async () => (find((element) => element.type === "form").props.onSubmit as (event: unknown) => void)({ preventDefault() {} })),
  }
}

test("₱1500 for a kilometre: the admin reads what the highest amounts are, before anything is sent", async (t) => {
  const page = await farePage(t)
  await page.type("perKmFare", "1500")
  await page.save()
  assert.equal(page.question(), false)
  assert.equal(
    page.message(),
    "Check the fares: Give them a name of at least 2 letters and fill in every amount. 0 is allowed. The highest amounts are ₱10,000 for the base and the minimum fare, and ₱1,000 for a kilometre and an extra passenger.",
  )
  assert.equal(page.messageStays(), 15, "38 words can't be read in the usual 5 seconds")
  await page.type("perKmFare", "1000")
  await page.save()
  assert.equal(page.question(), true, "₱1000 is allowed: now the page asks if these fares should be used")
})
