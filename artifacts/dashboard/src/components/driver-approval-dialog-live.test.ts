import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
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
const reviewedAt = "2026-12-28T10:05:00.000Z"
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  let body: object = String(url).includes("/auth/") ? { accessToken: "a-token", expiresIn: 900, user: admin } : {}
  if (init.method === "PATCH") {
    const { status, reason } = JSON.parse(String(init.body)) as { status: string; reason?: string }
    body = { user: { id: "d1" }, profile: { userId: "d1", approvalStatus: status, reviewReason: reason ?? null, reviewedAt } }
  }
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
}) as typeof fetch
const settle = () => act(async () => {
  for (let turn = 0; turn < 8; turn++) await new Promise(setImmediate)
})

type Row = { userId: string; approvalStatus: string; reviewReason: string | null; reviewedAt: string | null }

/** The window over a list that takes long to load again. */
async function open(t: TestContext, before: Omit<Row, "userId">, status: ApprovalRequest["status"]) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  let lists = 0
  let news: string | undefined
  let behind: Row | undefined
  const dialog = await run(
    () => {
      const [request, setRequest] = useState<ApprovalRequest | null>({
        target: { userId: "d1", fullName: "Rosa Cruz", approvalStatus: before.approvalStatus } as ApprovalRequest["target"],
        status,
      })
      // The page behind it: its list is asked for again, and no answer comes.
      const { data } = useQuery({
        queryKey: getListDriverApplicationsQueryKey(),
        queryFn: () => (lists++, new Promise<{ applications: Row[] }>(() => {})),
        initialData: { applications: [{ userId: "d1", ...before }] },
        staleTime: Infinity,
      })
      behind = data.applications[0]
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
  return {
    write: (reason: string) =>
      act(async () => (elementsIn(dialog.tree()).find((element) => element.props.id === "review-reason")!.props.onChange as (event: unknown) => void)({ target: { value: reason } })),
    press: async (words: RegExp) => {
      const button = elementsIn(dialog.tree()).findLast((element) => element.props.onClick && words.test(textOf(element)))!
      await act(async () => (button.props.onClick as () => void)())
      await settle()
    },
    now: () => ({ isOpen: (dialog.tree() as ReactElement<{ open: boolean }>).props.open, news, lists, behind }),
  }
}

test("a saved approval closes the window at once, also when the list behind it takes long to load again", async (t) => {
  const window = await open(t, { approvalStatus: "pending", reviewReason: null, reviewedAt: null }, "approved")
  await window.press(/Approve/)
  const { behind, ...rest } = window.now()
  assert.deepEqual(rest, { isOpen: false, news: "Driver access granted", lists: 1 }, "the list is read again")
  assert.equal(behind?.approvalStatus, "approved", "and shows it already")
})

test("the list behind shows the reason of this decision, not the one from before", async (t) => {
  const old = { reviewReason: "The licence is not readable.", reviewedAt: "2026-11-02T01:00:00.000Z" }
  const again = await open(t, { approvalStatus: "rejected", ...old }, "approved")
  await again.press(/Approve/)
  assert.deepEqual(again.now().behind, { userId: "d1", approvalStatus: "approved", reviewReason: null, reviewedAt })

  const end = await open(t, { approvalStatus: "approved", ...old }, "revoked")
  await end.write("  He sold the vehicle.  ")
  await end.press(/Revoke/)
  assert.deepEqual(end.now().behind, { userId: "d1", approvalStatus: "revoked", reviewReason: "He sold the vehicle.", reviewedAt })
})
