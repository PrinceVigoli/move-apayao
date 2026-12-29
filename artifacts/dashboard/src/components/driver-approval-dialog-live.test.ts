import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, useState, type ReactElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { getListDriverApplicationsQueryKey } from "@workspace/api-client-react"
import { elementsIn, textOf } from "../test-support/render"
import type { ApprovalRequest } from "./driver-approval-dialog"

const { DriverApprovalDialog } = await import("./driver-approval-dialog")
const { AuthProvider } = await import("../lib/auth-context")
const { useToast } = await import("../hooks/use-toast")

const admin = { id: "a1", email: "office@example.ph", role: "admin", fullName: "Ana Cruz" }
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => JSON.stringify(admin), setItem() {}, removeItem() {} },
})
globalThis.fetch = (async (url: string) => {
  const body = String(url).includes("/auth/") ? { accessToken: "a-token", expiresIn: 900, user: admin } : {}
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
}) as typeof fetch
const settle = () => act(async () => {
  for (let turn = 0; turn < 8; turn++) await new Promise(setImmediate)
})

test("a saved approval closes the window at once, also when the list behind it takes long to load again", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  let lists = 0
  let news: string | undefined
  let behind: string | undefined
  const dialog = await run(
    () => {
      const [request, setRequest] = useState<ApprovalRequest | null>({
        target: { userId: "d1", fullName: "Rosa Cruz", approvalStatus: "pending" },
        status: "approved",
      })
      // The page behind it: its list is asked for again, and no answer comes.
      const { data } = useQuery({
        queryKey: getListDriverApplicationsQueryKey(),
        queryFn: () => (lists++, new Promise<{ applications: { userId: string; approvalStatus: string }[] }>(() => {})),
        initialData: { applications: [{ userId: "d1", approvalStatus: "pending" }] },
        staleTime: Infinity,
      })
      behind = data.applications[0]!.approvalStatus
      news = useToast().toasts[0]?.title as string | undefined
      return DriverApprovalDialog({ request, onClose: () => setRequest(null) })
    },
    (node: ReactNode) =>
createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, node)),
  )
  t.after(async () => {
    await dialog.end()
    client.clear()
  })
  await settle()
  const isOpen = () => (dialog.tree() as ReactElement<{ open: boolean }>).props.open
  const approve = elementsIn(dialog.tree()).find((element) => element.props.onClick && textOf(element).includes("Approve"))!
  await act(async () => (approve.props.onClick as () => void)())
  await settle()
  assert.equal(isOpen(), false)
  assert.equal(news, "Driver access granted")
  assert.equal(lists, 1, "the list is read again")
  assert.equal(behind, "approved", "and shows it already")
})
